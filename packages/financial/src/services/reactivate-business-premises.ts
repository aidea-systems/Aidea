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
  findBusinessPremisesById,
  reactivateBusinessPremisesRow,
  replaceBusinessPremisesMetadata,
} from '../infrastructure/repositories/business-premises-repository.js';

export type ReactivateBusinessPremisesError = {
  kind: 'BusinessPremisesNotFound';
  id: BusinessPremisesId;
};

/**
 * Reactivate a business premises per ADR 0013. The mirror of
 * `deactivateBusinessPremises`, with the same idempotency: reactivating an
 * active one changes no state; a `reason` is recorded in
 * `metadata.lifecycle_history` either way; active and no reason is a
 * true no-op.
 *
 * The code cannot collide on the way back: the unique index counts
 * deactivated rows, so nothing could take it meanwhile.
 */
export async function reactivateBusinessPremises(
  db: Database,
  id: BusinessPremisesId,
  reason?: string,
): Promise<Result<BusinessPremises, ReactivateBusinessPremisesError>> {
  type Outcome = Result<BusinessPremises, ReactivateBusinessPremisesError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const premises = await findBusinessPremisesById(tx, id);
    if (premises === null) {
      return err({ kind: 'BusinessPremisesNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = !premises.isActive;

    if (!stateChange && reasonValue === null) {
      return ok(premises);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'reactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const newMetadata = buildMetadataWithLifecycleEntry(premises.metadata, historyEntry);

    if (stateChange) {
      await reactivateBusinessPremisesRow(tx, id, newMetadata);
    } else {
      await replaceBusinessPremisesMetadata(tx, id, newMetadata);
    }

    const refreshed = await findBusinessPremisesById(tx, id);
    if (refreshed === null) {
      throw new Error(
        `reactivateBusinessPremises: business premises ${id} disappeared mid-transaction`,
      );
    }
    return ok(refreshed);
  });
}
