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
 * `name`, `industry`, `city`, `address`, `businessDayStartHour`,
 * `timeZone` and `metadata` can change. `legalEntityId` and `parentUnitId` cannot:
 * neither is in `UpdatableBusinessUnitFields`. "Moving" a venue to
 * another company, or under another unit, is a new business unit (see
 * docs/modules/org.md).
 *
 * `name`, `city` and `address` must already be trimmed; `city` and
 * `address` take `null` to clear them. `businessDayStartHour` must be a
 * whole number from 0 to 23; the caller validates it at its boundary,
 * and the DB CHECK rejects anything else. `metadata` replaces wholesale.
 *
 * Changing `industry` changes which screens the frontend opens. It
 * leaves the unit's module switches as they are: the preset is applied
 * once, at creation.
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
