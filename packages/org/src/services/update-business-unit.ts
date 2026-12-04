import { type BusinessUnitId, type Result, err, ok } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { BusinessUnit, UpdatableBusinessUnitFields } from '../domain/business-unit.js';
import {
  findBusinessUnitById,
  isBusinessUnitNameUniqueViolation,
  updateBusinessUnitFields,
} from '../infrastructure/repositories/business-unit-repository.js';

export type UpdateBusinessUnitError =
  | { kind: 'BusinessUnitNotFound'; id: BusinessUnitId }
  | { kind: 'CannotUpdateInactiveBusinessUnit'; id: BusinessUnitId }
  | { kind: 'BusinessUnitNameAlreadyExists'; name: string };

/**
 * Apply a partial update to a business unit per ADR 0013.
 *
 * Only `name` and `metadata` can change. `legalEntityId` cannot: it is
 * not in `UpdatableBusinessUnitFields`, and "moving" a venue to another
 * company is a new business unit (see docs/modules/org.md). `name` must
 * already be trimmed. `metadata` replaces wholesale.
 *
 * An inactive unit is rejected; reactivate it first. An empty `fields`
 * object is a no-op that returns the current state.
 */
export async function updateBusinessUnit(
  db: Database,
  id: BusinessUnitId,
  fields: Partial<UpdatableBusinessUnitFields>,
): Promise<Result<BusinessUnit, UpdateBusinessUnitError>> {
  try {
    type Outcome = Result<BusinessUnit, UpdateBusinessUnitError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const businessUnit = await findBusinessUnitById(tx, id);
      if (businessUnit === null) {
        return err({ kind: 'BusinessUnitNotFound', id });
      }
      if (!businessUnit.isActive) {
        return err({ kind: 'CannotUpdateInactiveBusinessUnit', id });
      }

      await updateBusinessUnitFields(tx, id, fields);

      const refreshed = await findBusinessUnitById(tx, id);
      if (refreshed === null) {
        throw new Error(`updateBusinessUnit: business unit ${id} disappeared mid-transaction`);
      }
      return ok(refreshed);
    });
  } catch (e: unknown) {
    if (isBusinessUnitNameUniqueViolation(e) && fields.name !== undefined) {
      return err({ kind: 'BusinessUnitNameAlreadyExists', name: fields.name });
    }
    throw e;
  }
}
