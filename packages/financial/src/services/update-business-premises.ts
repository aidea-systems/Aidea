import { type BusinessPremisesId, type Result, err, ok } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type {
  BusinessPremises,
  UpdatableBusinessPremisesFields,
} from '../domain/business-premises.js';
import {
  findBusinessPremisesById,
  updateBusinessPremisesFields,
} from '../infrastructure/repositories/business-premises-repository.js';

export type UpdateBusinessPremisesError =
  | { kind: 'BusinessPremisesNotFound'; id: BusinessPremisesId }
  | { kind: 'CannotUpdateInactiveBusinessPremises'; id: BusinessPremisesId };

/**
 * Apply a partial update to a business premises per ADR 0013.
 *
 * `name`, `address` and `metadata` can change. `code` and
 * `legalEntityId` cannot: they are not in
 * `UpdatableBusinessPremisesFields`, because issued receipts carry the
 * code. A premises registered under another code is a new premises.
 *
 * `address` is replaced as a whole, and so is `metadata`. An inactive
 * premises is rejected; reactivate it first. An empty `fields` object
 * is a no-op that returns the current state.
 */
export async function updateBusinessPremises(
  db: Database,
  id: BusinessPremisesId,
  fields: Partial<UpdatableBusinessPremisesFields>,
): Promise<Result<BusinessPremises, UpdateBusinessPremisesError>> {
  type Outcome = Result<BusinessPremises, UpdateBusinessPremisesError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const premises = await findBusinessPremisesById(tx, id);
    if (premises === null) {
      return err({ kind: 'BusinessPremisesNotFound', id });
    }
    if (!premises.isActive) {
      return err({ kind: 'CannotUpdateInactiveBusinessPremises', id });
    }

    await updateBusinessPremisesFields(tx, id, fields);

    const refreshed = await findBusinessPremisesById(tx, id);
    if (refreshed === null) {
      throw new Error(
        `updateBusinessPremises: business premises ${id} disappeared mid-transaction`,
      );
    }
    return ok(refreshed);
  });
}
