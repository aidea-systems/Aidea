import {
  type LifecycleHistoryEntry,
  type Result,
  type TaxClassId,
  buildMetadataWithLifecycleEntry,
  err,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { TaxClass } from '../domain/tax-class.js';
import {
  findTaxClassById,
  reactivateTaxClassRow,
  replaceTaxClassMetadata,
} from '../infrastructure/repositories/tax-class-repository.js';

export type ReactivateTaxClassError = { kind: 'TaxClassNotFound'; id: TaxClassId };

/**
 * Reactivate a tax class per ADR 0013. The mirror of
 * `deactivateTaxClass`, with the same idempotency: reactivating an
 * active class changes no state; a `reason` is recorded in
 * `metadata.lifecycle_history` either way; active and no reason is a
 * true no-op.
 *
 * The name cannot collide on the way back: the unique index counts
 * deactivated classes, so no other class could take it meanwhile.
 */
export async function reactivateTaxClass(
  db: Database,
  id: TaxClassId,
  reason?: string,
): Promise<Result<TaxClass, ReactivateTaxClassError>> {
  type Outcome = Result<TaxClass, ReactivateTaxClassError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const taxClass = await findTaxClassById(tx, id);
    if (taxClass === null) {
      return err({ kind: 'TaxClassNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = !taxClass.isActive;

    if (!stateChange && reasonValue === null) {
      return ok(taxClass);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'reactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const newMetadata = buildMetadataWithLifecycleEntry(taxClass.metadata, historyEntry);

    if (stateChange) {
      await reactivateTaxClassRow(tx, id, newMetadata);
    } else {
      await replaceTaxClassMetadata(tx, id, newMetadata);
    }

    const refreshed = await findTaxClassById(tx, id);
    if (refreshed === null) {
      throw new Error(`reactivateTaxClass: tax class ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
