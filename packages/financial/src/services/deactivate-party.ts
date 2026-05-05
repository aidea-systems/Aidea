import { type PartyId, type Result, err, ok } from '@bi/core';
import type { LifecycleHistoryEntry, Party } from '../domain/party.js';
import type { Database } from '../infrastructure/db/client.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  buildMetadataWithLifecycleEntry,
  deactivatePartyRow,
  findPartyById,
  replacePartyMetadata,
} from '../infrastructure/repositories/party-repository.js';

export type DeactivatePartyError =
  | { kind: 'PartyNotFound'; id: PartyId }
  | { kind: 'CannotDeactivateSelfParty'; id: PartyId };

/**
 * Deactivate a non-self Party per ADR 0013.
 *
 * Idempotent: deactivating an already-inactive Party is a no-op for the
 * `is_active` / `deactivated_at` columns; the original `deactivated_at`
 * is preserved. The `reason` argument, when provided, is appended to
 * `metadata.lifecycle_history` regardless of state-change — the
 * *attempt* is auditable even when the state didn't move.
 *
 * The combination "already-inactive AND no reason supplied" is a true
 * no-op: no UPDATE is issued, `updated_at` is preserved.
 *
 * Self-Parties forbid this operation; cascading deactivation lives in
 * the future `deactivateLegalEntity` (backlog).
 *
 * `metadata.lifecycle_history` is appended to via read-modify-write in
 * JS rather than jsonb concatenation in SQL. This is consistent with
 * ADR 0013's "callers wanting partial change to a jsonb field
 * read-modify-write the full new value" rule for updates, and avoids
 * the fragile `jsonb_set + COALESCE + ||` SQL expression. The pattern
 * is a stopgap until the dedicated audit-log entity lands (backlog).
 */
export async function deactivateParty(
  db: Database,
  id: PartyId,
  reason?: string,
): Promise<Result<Party, DeactivatePartyError>> {
  type Outcome = Result<Party, DeactivatePartyError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const party = await findPartyById(tx, id);
    if (party === null) {
      return err({ kind: 'PartyNotFound', id });
    }
    if (party.type === 'self') {
      return err({ kind: 'CannotDeactivateSelfParty', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = party.isActive;

    if (!stateChange && reasonValue === null) {
      // True no-op: already inactive, no reason recorded. Don't even
      // touch the row so updated_at is preserved.
      return ok(party);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'deactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };

    const newMetadata = buildMetadataWithLifecycleEntry(party.metadata, historyEntry);
    if (stateChange) {
      // First-time deactivation: flip is_active, set deactivated_at,
      // append history. Single UPDATE.
      await deactivatePartyRow(tx, id, newMetadata);
    } else {
      // Already inactive but a reason was provided. Append history only;
      // `is_active` and `deactivated_at` stay as they were.
      await replacePartyMetadata(tx, id, newMetadata);
    }

    const refreshed = await findPartyById(tx, id);
    if (refreshed === null) {
      throw new Error(`deactivateParty: party ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
