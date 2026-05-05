import { type PartyId, type Result, err, ok } from '@bi/core';
import type { LifecycleHistoryEntry, Party } from '../domain/party.js';
import type { Database } from '../infrastructure/db/client.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  buildMetadataWithLifecycleEntry,
  findPartyById,
  reactivatePartyRow,
  replacePartyMetadata,
} from '../infrastructure/repositories/party-repository.js';

export type ReactivatePartyError =
  | { kind: 'PartyNotFound'; id: PartyId }
  | { kind: 'CannotReactivateSelfParty'; id: PartyId };

/**
 * Reactivate a non-self Party per ADR 0013. Symmetric to deactivateParty:
 *
 * - Idempotent on already-active Parties (no-op state change).
 * - `reason` argument, when provided, is appended to
 *   `metadata.lifecycle_history` regardless of state-change.
 * - Already-active AND no reason → true no-op (no UPDATE issued,
 *   `updated_at` preserved).
 * - Self-Parties forbid this operation (their lifecycle is owned by
 *   the parent LegalEntity).
 *
 * On state-change, `deactivated_at` is cleared back to NULL — the
 * "when did this stop being active" timestamp resets per ADR 0009. The
 * lifecycle_history array preserves the audit trail.
 */
export async function reactivateParty(
  db: Database,
  id: PartyId,
  reason?: string,
): Promise<Result<Party, ReactivatePartyError>> {
  type Outcome = Result<Party, ReactivatePartyError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const party = await findPartyById(tx, id);
    if (party === null) {
      return err({ kind: 'PartyNotFound', id });
    }
    if (party.type === 'self') {
      return err({ kind: 'CannotReactivateSelfParty', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = !party.isActive;

    if (!stateChange && reasonValue === null) {
      // True no-op: already active, no reason recorded.
      return ok(party);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'reactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const newMetadata = buildMetadataWithLifecycleEntry(party.metadata, historyEntry);

    if (stateChange) {
      await reactivatePartyRow(tx, id, newMetadata);
    } else {
      await replacePartyMetadata(tx, id, newMetadata);
    }

    const refreshed = await findPartyById(tx, id);
    if (refreshed === null) {
      throw new Error(`reactivateParty: party ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
