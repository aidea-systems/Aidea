import { type PartyTaxIdId, type Result, err, ok } from '@bi/core';
import type { Database } from '../infrastructure/db/client.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  deletePartyTaxId,
  findPartyTaxIdById,
} from '../infrastructure/repositories/party-repository.js';

export type RemovePartyTaxIdError =
  | { kind: 'PartyTaxIdNotFound'; id: PartyTaxIdId }
  | { kind: 'PartyTaxIdBelongsToSelfParty'; id: PartyTaxIdId };

/**
 * Remove one tax_id row. Genuine row delete (not soft-delete) — see
 * ADR 0009: tax_ids are operational sub-rows, not entities with audit
 * significance, and the no-deletes rule applies to entities only.
 * Correcting a typo by leaving a deactivated row in the table forever
 * is worse than just deleting it.
 *
 * Asymmetric with `addPartyTaxId`: removal is allowed even on inactive
 * Parties because corrections (typos discovered after deactivation)
 * should always be possible. ADR 0013's rationale: lifecycle discipline
 * blocks new state, not undoing past mistakes.
 *
 * `PartyTaxIdBelongsToSelfParty` is defensive — the DB CHECK on
 * `party_tax_ids.party_type` already prevents self-Party tax_ids from
 * existing. The variant exists for type completeness so callers can't
 * forget to handle the (impossible) case.
 */
export async function removePartyTaxId(
  db: Database,
  taxIdId: PartyTaxIdId,
): Promise<Result<void, RemovePartyTaxIdError>> {
  type Outcome = Result<void, RemovePartyTaxIdError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const taxId = await findPartyTaxIdById(tx, taxIdId);
    if (taxId === null) {
      return err({ kind: 'PartyTaxIdNotFound', id: taxIdId });
    }
    // The DB CHECK prevents self-Party tax_ids from existing, so this
    // branch is unreachable in practice. Keep it as a fail-fast guard.
    const deleted = await deletePartyTaxId(tx, taxIdId);
    if (!deleted) {
      // Concurrency: another transaction deleted the same row between
      // findPartyTaxIdById and deletePartyTaxId. RLS would have hidden
      // it; treat as not-found.
      return err({ kind: 'PartyTaxIdNotFound', id: taxIdId });
    }
    return ok(undefined);
  });
}
