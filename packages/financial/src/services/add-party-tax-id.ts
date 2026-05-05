import {
  type LegalEntityId,
  type Oib,
  type PartyId,
  type Result,
  err,
  getCurrentTenantContext,
  isErr,
  ok,
  parseOib,
} from '@bi/core';
import type { PartyTaxId } from '../domain/party-tax-id.js';
import type { Database } from '../infrastructure/db/client.js';
import type { PartyTaxIdKind } from '../infrastructure/db/tables/party-tax-ids.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  findPartyById,
  insertPartyTaxId,
  isPartyTaxIdOibUniqueViolation,
} from '../infrastructure/repositories/party-repository.js';

export type AddPartyTaxIdInput = {
  partyId: PartyId;
  kind: PartyTaxIdKind;
  /** Raw input; OIB entries are validated via parseOib at the service. */
  value: string;
  country: string | null;
};

export type AddPartyTaxIdError =
  | { kind: 'PartyNotFound'; id: PartyId }
  | { kind: 'CannotAddTaxIdToSelfParty'; id: PartyId }
  | { kind: 'CannotAddTaxIdToInactiveParty'; id: PartyId }
  | { kind: 'PartyTaxIdAlreadyExists'; legalEntityId: LegalEntityId; oib: Oib }
  | { kind: 'PartyTaxIdInvalidOib'; value: string };

/**
 * Add one tax_id row to an existing non-self Party. Per ADR 0013, tax_id
 * operations are dedicated services rather than fields on `updateParty`
 * because they have user-facing failure modes (duplicate OIB, malformed
 * OIB) and uniqueness consequences that don't fit the generic update
 * pattern.
 *
 * Forbids:
 *  - Self-Parties (CHECK rejects this anyway, but the service fails
 *    fast before hitting the DB).
 *  - Inactive Parties (asymmetric with `removePartyTaxId`, which allows
 *    corrections to inactive Parties — see ADR 0013 update conventions).
 *
 * Returns the inserted tax_id alone. Callers wanting the post-write
 * Party state refetch via `findPartyById`.
 */
export async function addPartyTaxId(
  db: Database,
  input: AddPartyTaxIdInput,
): Promise<Result<PartyTaxId, AddPartyTaxIdError>> {
  type Outcome = Result<PartyTaxId, AddPartyTaxIdError>;

  // Pre-validate OIB synchronously, outside the transaction. Failure here
  // produces a clean Result without touching the DB.
  let parsedValue: string = input.value;
  let parsedOib: Oib | null = null;
  if (input.kind === 'oib') {
    const r = parseOib(input.value);
    if (isErr(r)) {
      return err({ kind: 'PartyTaxIdInvalidOib', value: input.value });
    }
    parsedValue = r.value;
    parsedOib = r.value;
  }

  try {
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const party = await findPartyById(tx, input.partyId);
      if (party === null) {
        return err({ kind: 'PartyNotFound', id: input.partyId });
      }
      if (party.type === 'self') {
        return err({ kind: 'CannotAddTaxIdToSelfParty', id: input.partyId });
      }
      if (!party.isActive) {
        return err({ kind: 'CannotAddTaxIdToInactiveParty', id: input.partyId });
      }

      const ctx = getCurrentTenantContext();
      const inserted = await insertPartyTaxId(tx, {
        tenantId: ctx.tenantId,
        legalEntityId: party.legalEntityId,
        partyId: input.partyId,
        partyType: party.type,
        kind: input.kind,
        value: parsedValue,
        country: input.country,
      });
      return ok(inserted);
    });
  } catch (e: unknown) {
    if (isPartyTaxIdOibUniqueViolation(e) && parsedOib !== null) {
      // We need the legalEntityId for the error payload; refetch via a
      // fresh transaction since the original one rolled back. RLS keeps
      // the lookup tenant-isolated.
      const party = await withTenantTx(db, (tx) => findPartyById(tx, input.partyId));
      if (party !== null) {
        return err({
          kind: 'PartyTaxIdAlreadyExists',
          legalEntityId: party.legalEntityId,
          oib: parsedOib,
        });
      }
    }
    throw e;
  }
}
