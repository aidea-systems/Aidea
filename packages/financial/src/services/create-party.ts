import {
  type LegalEntityId,
  type Oib,
  type Result,
  err,
  getCurrentTenantContext,
  isErr,
  ok,
  parseOib,
} from '@bi/core';
import type { Address } from '../domain/address.js';
import type { BankAccountInfo } from '../domain/bank-account-info.js';
import type { Contact } from '../domain/contact.js';
import type { Party } from '../domain/party.js';
import type { Database } from '../infrastructure/db/client.js';
import type { PartyRelationships, PartyType } from '../infrastructure/db/tables/parties.js';
import type { PartyTaxIdKind } from '../infrastructure/db/tables/party-tax-ids.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import { findLegalEntityById } from '../infrastructure/repositories/legal-entity-repository.js';
import {
  findPartyById,
  insertNonSelfParty,
  insertPartyTaxId,
  isPartyTaxIdOibUniqueViolation,
} from '../infrastructure/repositories/party-repository.js';

/**
 * Input shape for non-self Party creation. The `type` union excludes
 * `'self'` at the type layer — self-Parties are owned by the LegalEntity
 * bootstrap (`createLegalEntity`) and have no other sanctioned creation
 * path. The Zod schema at the API boundary mirrors this exclusion;
 * belt and suspenders.
 *
 * `relationships` is a `Partial` shape merged with all-false defaults.
 * `is_self` is forced to `false` regardless of input — non-self Parties
 * always have `is_self = false`. Per ADR 0013's "replace-not-merge"
 * rule applies to *updates*; on creation, defaulting unspecified flags
 * to false is the natural read.
 *
 * `taxIds` are optional initial tax-id rows that land in
 * `party_tax_ids` in the same transaction as the Party row. OIB entries
 * are validated via `parseOib` before insert; failure rolls the whole
 * call back. The duplicate-OIB unique violation also rolls back atomically.
 */
export type CreatePartyInput = {
  legalEntityId: LegalEntityId;
  type: Exclude<PartyType, 'self'>;
  legalName: string;
  displayName: string;
  taxIds?: ReadonlyArray<{
    kind: PartyTaxIdKind;
    value: string;
    country: string | null;
  }>;
  addresses?: readonly Address[];
  contacts?: readonly Contact[];
  bankAccounts?: readonly BankAccountInfo[];
  relationships?: Partial<PartyRelationships>;
  metadata?: Record<string, unknown>;
};

export type CreatePartyError =
  | { kind: 'LegalEntityNotFound'; legalEntityId: LegalEntityId }
  | { kind: 'PartyTaxIdAlreadyExists'; legalEntityId: LegalEntityId; oib: Oib }
  | { kind: 'PartyTaxIdInvalidOib'; value: string };

const ALL_FALSE_RELATIONSHIPS: PartyRelationships = {
  is_customer: false,
  is_supplier: false,
  is_employee: false,
  is_tax_authority: false,
  is_bank: false,
  is_self: false,
};

/**
 * Sole sanctioned entry point for creating non-self Parties. Single-table
 * insert (no atomic-pair bootstrap — that's only LegalEntity ↔ self-Party).
 * Optional initial `taxIds` land in `party_tax_ids` in the same
 * transaction as the Party row; if any tax_id is invalid (malformed OIB
 * or duplicate), the whole call rolls back.
 *
 * Pre-checks the parent LegalEntity exists (and is active) in the
 * current tenant before the insert. The alternative (rely on FK
 * violation translation) is cheaper but produces a worse error
 * message; the explicit lookup costs one extra SELECT inside the
 * already-running transaction. This sets the convention for future
 * service operations that need a parent-exists guard.
 *
 * Tenant context is required — read via `getCurrentTenantContext()`
 * inside `withTenantTx`. The caller wraps via `runWithTenantContext`
 * (auth middleware does this for HTTP) or `withExplicitTenant` for
 * service-mode work.
 */
export async function createParty(
  db: Database,
  input: CreatePartyInput,
): Promise<Result<Party, CreatePartyError>> {
  // Validate OIB tax_ids up front, outside the transaction. Failure here
  // is purely structural — no DB work to roll back.
  const taxIds = input.taxIds ?? [];
  const validatedTaxIds: Array<{
    kind: PartyTaxIdKind;
    value: string;
    country: string | null;
    parsedOib: Oib | null;
  }> = [];
  for (const t of taxIds) {
    if (t.kind === 'oib') {
      const parsed = parseOib(t.value);
      if (isErr(parsed)) {
        return err({ kind: 'PartyTaxIdInvalidOib', value: t.value });
      }
      validatedTaxIds.push({
        kind: t.kind,
        value: parsed.value,
        country: t.country,
        parsedOib: parsed.value,
      });
    } else {
      validatedTaxIds.push({
        kind: t.kind,
        value: t.value,
        country: t.country,
        parsedOib: null,
      });
    }
  }

  const mergedRelationships: PartyRelationships = {
    ...ALL_FALSE_RELATIONSHIPS,
    ...(input.relationships ?? {}),
    is_self: false,
  };

  // The currently-being-inserted OIB. Captured outside the try so the
  // catch block can name the offending value when the unique index fires.
  let attemptedOib: Oib | null = null;

  try {
    type Outcome = Result<Party, CreatePartyError>;
    const result = await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const legalEntity = await findLegalEntityById(tx, input.legalEntityId);
      if (legalEntity === null || !legalEntity.isActive) {
        // Treat inactive LegalEntities as not-found at the API boundary
        // — both are unusable for new Party creation, and surfacing a
        // distinct "inactive" variant would leak existence to callers
        // who shouldn't be able to observe deactivated entities.
        return err({
          kind: 'LegalEntityNotFound',
          legalEntityId: input.legalEntityId,
        });
      }

      const partyId = await insertNonSelfParty(tx, {
        tenantId: ctx.tenantId,
        legalEntityId: input.legalEntityId,
        type: input.type,
        legalName: input.legalName,
        displayName: input.displayName,
        addresses: input.addresses ?? [],
        contacts: input.contacts ?? [],
        bankAccounts: input.bankAccounts ?? [],
        relationships: mergedRelationships,
        metadata: input.metadata ?? {},
      });

      for (const t of validatedTaxIds) {
        attemptedOib = t.parsedOib;
        await insertPartyTaxId(tx, {
          tenantId: ctx.tenantId,
          legalEntityId: input.legalEntityId,
          partyId,
          partyType: input.type,
          kind: t.kind,
          value: t.value,
          country: t.country,
        });
      }
      attemptedOib = null;

      const hydrated = await findPartyById(tx, partyId);
      if (hydrated === null) {
        // The Party we just inserted in this transaction must be visible
        // to a same-transaction read. If not, that's an infrastructure
        // bug (RLS misconfigured, schema drift), not a domain outcome.
        throw new Error(`createParty: just-inserted party ${partyId} not found in same tx`);
      }
      return ok(hydrated);
    });
    return result;
  } catch (e: unknown) {
    if (isPartyTaxIdOibUniqueViolation(e) && attemptedOib !== null) {
      return err({
        kind: 'PartyTaxIdAlreadyExists',
        legalEntityId: input.legalEntityId,
        oib: attemptedOib,
      });
    }
    throw e;
  }
}
