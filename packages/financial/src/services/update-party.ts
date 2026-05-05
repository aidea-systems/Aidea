import { type PartyId, type Result, err, ok } from '@bi/core';
import type { Party, UpdatablePartyFields } from '../domain/party.js';
import type { Database } from '../infrastructure/db/client.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  findPartyById,
  updatePartyFields,
} from '../infrastructure/repositories/party-repository.js';

export type UpdatePartyError =
  | { kind: 'PartyNotFound'; id: PartyId }
  | { kind: 'CannotUpdateSelfParty'; id: PartyId }
  | { kind: 'CannotUpdateInactiveParty'; id: PartyId };

/**
 * Apply a partial update to a Party per ADR 0013.
 *
 * Only fields in `UpdatablePartyFields` are mutable; the type system
 * rejects attempts to update `id`, `tenantId`, `legalEntityId`, `type`,
 * `legalName`, `taxIds`, `isActive`, `deactivatedAt`, `createdAt`, or
 * `updatedAt` at the call site. Self-Parties are forbidden (their
 * lifecycle is owned by the parent LegalEntity); inactive Parties are
 * forbidden too — to edit a deactivated Party, reactivate it first,
 * apply the update, then deactivate again. This sequence is the
 * sanctioned workaround and is documented on `CannotUpdateInactiveParty`.
 *
 * jsonb fields replace wholesale, not merge — see ADR 0013. An empty
 * `fields` object is a no-op that returns the current Party state
 * unchanged (idempotent).
 */
export async function updateParty(
  db: Database,
  id: PartyId,
  fields: Partial<UpdatablePartyFields>,
): Promise<Result<Party, UpdatePartyError>> {
  type Outcome = Result<Party, UpdatePartyError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const party = await findPartyById(tx, id);
    if (party === null) {
      return err({ kind: 'PartyNotFound', id });
    }
    if (party.type === 'self') {
      return err({ kind: 'CannotUpdateSelfParty', id });
    }
    if (!party.isActive) {
      // Inactive parties reject updates. To correct an inactive Party,
      // reactivate it (`reactivateParty`), update fields, then
      // deactivate it again (`deactivateParty`). This sequence is
      // explicit by design — the alternative (silently allowing
      // updates to inactive entities) makes the deactivation contract
      // ambiguous.
      return err({ kind: 'CannotUpdateInactiveParty', id });
    }

    await updatePartyFields(tx, id, fields);

    const refreshed = await findPartyById(tx, id);
    if (refreshed === null) {
      // The Party we just looked up and (possibly) updated must still
      // be visible inside the same transaction. Disappearance here is
      // an infrastructure invariant violation, not a domain outcome.
      throw new Error(`updateParty: party ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
