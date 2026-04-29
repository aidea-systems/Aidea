import type { LegalEntityId, PartyId } from '@bi/core';
import { eq } from 'drizzle-orm';
import type { Party } from '../../domain/party.js';
import { type PartyRelationships, type PartyType, parties } from '../db/tables/parties.js';
import type { TenantTx } from '../db/with-tenant-tx.js';

export type PartyInsertData = {
  /**
   * Required because the bootstrap path captures the Party id from the
   * preceding `legal_entities.base_party_id` insert (generated at SQL via
   * `gen_random_uuid()`). Session 1.2 will add a no-id variant that lets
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

/**
 * Inserts a Party row. The application convention (not enforced at the
 * DB layer) is that `type='self'` parties are only created via
 * `createLegalEntity` as part of the atomic bootstrap. Direct
 * `insertParty({ type: 'self', ... })` outside that path is forbidden by
 * code review; the DB will accept it (so this function works for the
 * bootstrap case), but downstream code assumes the LegalEntity↔self-Party
 * pairing is established only by the service.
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
  return rowToParty(row);
}

export async function findPartyById(tx: TenantTx, id: PartyId): Promise<Party | null> {
  const rows = await tx.select().from(parties).where(eq(parties.id, id)).limit(1);
  const row = rows[0];
  return row ? rowToParty(row) : null;
}

function rowToParty(row: typeof parties.$inferSelect): Party {
  // Session 1.2a wires the full Party domain type but does not yet hydrate
  // the jsonb arrays into their typed shapes (Address, Contact, etc.) or
  // join the normalized party_tax_ids rows. Returning explicit empty
  // defaults keeps the callers compiling against the new shape; 1.2b
  // replaces these defaults with real hydration logic (jsonb column reads
  // for arrays + a sub-select for taxIds).
  return {
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    type: row.type,
    legalName: row.legalName,
    displayName: row.displayName,
    taxIds: [],
    addresses: [],
    contacts: [],
    bankAccounts: [],
    relationships: row.relationships,
    metadata: {},
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
