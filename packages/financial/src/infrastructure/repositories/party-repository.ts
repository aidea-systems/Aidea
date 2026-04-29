import type { LegalEntityId, PartyId } from '@bi/core';
import { eq, inArray } from 'drizzle-orm';
import type { PartyTaxId } from '../../domain/party-tax-id.js';
import type { Party } from '../../domain/party.js';
import { type PartyRelationships, type PartyType, parties } from '../db/tables/parties.js';
import { partyTaxIds } from '../db/tables/party-tax-ids.js';
import type { TenantTx } from '../db/with-tenant-tx.js';
import {
  groupBy,
  parseAddresses,
  parseBankAccounts,
  parseContacts,
  parseMetadata,
  parsePartyType,
  parseRelationships,
  rowToPartyTaxId,
} from './party-mappers.js';

export type PartyInsertData = {
  /**
   * Required because the bootstrap path captures the Party id from the
   * preceding `legal_entities.base_party_id` insert (generated at SQL via
   * `gen_random_uuid()`). Session 1.2c will add a no-id variant that lets
   * the DB default generate the id for non-bootstrap parties.
   */
  id: PartyId;
  tenantId: string;
  legalEntityId: LegalEntityId;
  type: PartyType;
  legalName: string;
  displayName: string;
  relationships: PartyRelationships;
};

type PartyRow = typeof parties.$inferSelect;

/**
 * Inserts a Party row. The application convention (not enforced at the
 * DB layer) is that `type='self'` parties are only created via
 * `createLegalEntity` as part of the atomic bootstrap. Direct
 * `insertParty({ type: 'self', ... })` outside that path is forbidden by
 * code review; the DB will accept it (so this function works for the
 * bootstrap case), but downstream code assumes the LegalEntity↔self-Party
 * pairing is established only by the service.
 *
 * Freshly-inserted parties have no `party_tax_ids` rows (self-Parties
 * cannot have any per the DB CHECK; non-self parties acquire them via
 * future `addPartyTaxId` operations in Session 1.2c). The returned
 * domain Party therefore carries an empty `taxIds` array — no follow-up
 * query needed.
 */
export async function insertParty(tx: TenantTx, data: PartyInsertData): Promise<Party> {
  const inserted = await tx
    .insert(parties)
    .values({
      id: data.id,
      tenantId: data.tenantId,
      legalEntityId: data.legalEntityId,
      type: data.type,
      legalName: data.legalName,
      displayName: data.displayName,
      relationships: data.relationships,
    })
    .returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertParty: returning() yielded no row');
  }
  return rowToPartyExceptTaxIds(row, []);
}

export async function findPartyById(tx: TenantTx, id: PartyId): Promise<Party | null> {
  const rows = await tx.select().from(parties).where(eq(parties.id, id)).limit(1);
  const row = rows[0];
  if (!row) return null;
  const taxIds = await fetchTaxIdsForParty(tx, row.id);
  return rowToPartyExceptTaxIds(row, taxIds);
}

/**
 * Fetches `party_tax_ids` rows for a single Party. RLS keeps cross-tenant
 * results out; the predicate is purely on `party_id`. Used by the
 * single-row `findPartyById` path. List operations use
 * `hydratePartiesWithTaxIds` to avoid N+1.
 */
async function fetchTaxIdsForParty(tx: TenantTx, partyId: PartyId): Promise<PartyTaxId[]> {
  const rows = await tx.select().from(partyTaxIds).where(eq(partyTaxIds.partyId, partyId));
  return rows.map(rowToPartyTaxId);
}

/**
 * Bulk-loads `party_tax_ids` for a page of Parties and returns hydrated
 * Party domain objects. One query for the parties (the caller already has
 * the rows), one query for all their tax_ids; the in-memory groupBy fans
 * out per-party. Two queries total instead of N+1.
 */
export async function hydratePartiesWithTaxIds(
  tx: TenantTx,
  rows: readonly PartyRow[],
): Promise<readonly Party[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const allTaxIds = await tx.select().from(partyTaxIds).where(inArray(partyTaxIds.partyId, ids));
  const byPartyId = groupBy(allTaxIds.map(rowToPartyTaxId), (t) => t.partyId);
  return rows.map((row) => rowToPartyExceptTaxIds(row, byPartyId.get(row.id) ?? []));
}

/**
 * The mapper proper. Takes an already-fetched array of `PartyTaxId`
 * (which the caller acquired via either the single-row or bulk path) and
 * an unhydrated parties row, and returns the typed domain Party.
 *
 * jsonb fields are parsed structurally per ADR 0014; failure throws.
 */
export function rowToPartyExceptTaxIds(row: PartyRow, taxIds: readonly PartyTaxId[]): Party {
  return {
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    type: parsePartyType(row.type),
    legalName: row.legalName,
    displayName: row.displayName,
    taxIds,
    addresses: parseAddresses(row.addresses),
    contacts: parseContacts(row.contacts),
    bankAccounts: parseBankAccounts(row.bankAccounts),
    relationships: parseRelationships(row.relationships),
    metadata: parseMetadata(row.metadata),
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
