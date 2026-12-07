import {
  type BusinessPremisesId,
  type LifecycleHistoryEntry,
  type Result,
  buildMetadataWithLifecycleEntry,
  err,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { BusinessPremises } from '../domain/business-premises.js';
import {
  deactivateBusinessPremisesRow,
  findBusinessPremisesById,
  replaceBusinessPremisesMetadata,
} from '../infrastructure/repositories/business-premises-repository.js';

export type DeactivateBusinessPremisesError = {
  kind: 'BusinessPremisesNotFound';
  id: BusinessPremisesId;
};

/**
 * Deactivate a business premises per ADR 0013.
 *
 * Idempotent: deactivating an already-inactive one leaves `is_active`
 * and the original `deactivated_at` untouched. A `reason`, when given,
 * is appended to `metadata.lifecycle_history` either way, so the
 * attempt is on record even when the state did not move. Already
 * inactive and no reason is a true no-op: no UPDATE is issued.
 *
 * Its cash registers are not deactivated with it. What a deactivated
 * premises means for selling is the till's rule; here it only stops
 * edits and new registers (see docs/domain-model.md).
 */
export async function deactivateBusinessPremises(
  db: Database,
  id: BusinessPremisesId,
  reason?: string,
): Promise<Result<BusinessPremises, DeactivateBusinessPremisesError>> {
  type Outcome = Result<BusinessPremises, DeactivateBusinessPremisesError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const premises = await findBusinessPremisesById(tx, id);
    if (premises === null) {
      return err({ kind: 'BusinessPremisesNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = premises.isActive;

    if (!stateChange && reasonValue === null) {
      return ok(premises);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'deactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const newMetadata = buildMetadataWithLifecycleEntry(premises.metadata, historyEntry);

    if (stateChange) {
      await deactivateBusinessPremisesRow(tx, id, newMetadata);
    } else {
      await replaceBusinessPremisesMetadata(tx, id, newMetadata);
    }

    const refreshed = await findBusinessPremisesById(tx, id);
    if (refreshed === null) {
      throw new Error(
        `deactivateBusinessPremises: business premises ${id} disappeared mid-transaction`,
      );
    }
    return ok(refreshed);
  });
}
