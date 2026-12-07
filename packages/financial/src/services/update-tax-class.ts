import { type Result, type TaxClassId, err, getCurrentTenantContext, ok } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type RateHistoryEntry,
  type TaxClass,
  type UpdatableTaxClassFields,
  buildMetadataWithRateChange,
} from '../domain/tax-class.js';
import {
  type UpdatableTaxClassRowFields,
  findTaxClassById,
  isTaxClassNameUniqueViolation,
  lockTaxClassById,
  updateTaxClassFields,
} from '../infrastructure/repositories/tax-class-repository.js';

export type UpdateTaxClassError =
  | { kind: 'TaxClassNotFound'; id: TaxClassId }
  | { kind: 'CannotUpdateInactiveTaxClass'; id: TaxClassId }
  | { kind: 'TaxClassNameAlreadyExists'; name: string };

/**
 * Apply a partial update to a tax class per ADR 0013.
 *
 * `name`, either rate and `metadata` can change. `legalEntityId`
 * cannot: it is not in `UpdatableTaxClassFields`. `name` must already
 * be trimmed. `metadata` replaces wholesale.
 *
 * Changing a rate takes effect for everything calculated afterwards and
 * touches nothing already issued (ADR 0020). When a rate actually
 * moves, an entry with the old and new values, the acting user and the
 * time is appended to `metadata.rate_history`. If the same call also
 * replaces `metadata`, the entry is appended to the new value, so a
 * rate change always leaves its trace. Passing a rate equal to the
 * current one records nothing.
 *
 * The row is locked first, so two edits of one class run one after the
 * other and each history entry starts from the rates the previous edit
 * left.
 *
 * An inactive class is rejected; reactivate it first. An empty `fields`
 * object is a no-op that returns the current state.
 */
export async function updateTaxClass(
  db: Database,
  id: TaxClassId,
  fields: Partial<UpdatableTaxClassFields>,
): Promise<Result<TaxClass, UpdateTaxClassError>> {
  try {
    type Outcome = Result<TaxClass, UpdateTaxClassError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const current = await lockTaxClassById(tx, id);
      if (current === null) {
        return err({ kind: 'TaxClassNotFound', id });
      }
      if (!current.isActive) {
        return err({ kind: 'CannotUpdateInactiveTaxClass', id });
      }

      const nextVatRateBp = fields.vatRateBp ?? current.vatRateBp;
      const nextConsumptionTaxRateBp = fields.consumptionTaxRateBp ?? current.consumptionTaxRateBp;
      const ratesMoved =
        nextVatRateBp !== current.vatRateBp ||
        nextConsumptionTaxRateBp !== current.consumptionTaxRateBp;

      const rowFields: UpdatableTaxClassRowFields = {};
      if (fields.name !== undefined) rowFields.name = fields.name;
      if (fields.vatRateBp !== undefined) rowFields.vatRateBp = fields.vatRateBp;
      if (fields.consumptionTaxRateBp !== undefined) {
        rowFields.consumptionTaxRateBp = fields.consumptionTaxRateBp;
      }
      if (fields.metadata !== undefined) rowFields.metadata = fields.metadata;

      if (ratesMoved) {
        const entry: RateHistoryEntry = {
          vatRateBp: { from: current.vatRateBp, to: nextVatRateBp },
          consumptionTaxRateBp: {
            from: current.consumptionTaxRateBp,
            to: nextConsumptionTaxRateBp,
          },
          by: ctx.userId,
          occurredAt: new Date().toISOString(),
        };
        rowFields.metadata = buildMetadataWithRateChange(
          fields.metadata ?? current.metadata,
          entry,
        );
      }

      await updateTaxClassFields(tx, id, rowFields);

      const refreshed = await findTaxClassById(tx, id);
      if (refreshed === null) {
        throw new Error(`updateTaxClass: tax class ${id} disappeared mid-transaction`);
      }
      return ok(refreshed);
    });
  } catch (e: unknown) {
    if (isTaxClassNameUniqueViolation(e) && fields.name !== undefined) {
      return err({ kind: 'TaxClassNameAlreadyExists', name: fields.name });
    }
    throw e;
  }
}
