import type { LegalEntityId, Oib, PartyId, PartyTaxIdId } from '@bi/core';
import { type SQL, and, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import type { Address } from '../../domain/address.js';
import type { BankAccountInfo } from '../../domain/bank-account-info.js';
import type { Contact } from '../../domain/contact.js';
import type { PartyTaxId } from '../../domain/party-tax-id.js';
import type { LifecycleHistoryEntry, Party } from '../../domain/party.js';
import { type PartyRelationships, type PartyType, parties } from '../db/tables/parties.js';
import {
  type PartyTaxIdKind,
  type PartyTaxIdPartyType,
  partyTaxIds,
} from '../db/tables/party-tax-ids.js';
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

/**
 * Insert a non-self Party row, letting the DB generate the `id` via the
 * `gen_random_uuid()` default. Used by `createParty` for the runtime
 * write path; the bootstrap-only `insertParty` (above) keeps its
 * caller-supplied id contract for the LegalEntity↔self-Party atomic
 * pairing.
 *
 * Returns the inserted PartyId only. Callers that need the full hydrated
 * Party domain object follow up with `findPartyById(tx, id)` once the
 * dependent tax_id rows are in place — that path runs the row→domain
 * mapper exactly once and avoids a partial-hydration trap if the caller
 * inserts taxIds after this call.
 */
export type NonSelfPartyInsertData = {
  tenantId: string;
  legalEntityId: LegalEntityId;
  type: Exclude<PartyType, 'self'>;
  legalName: string;
  displayName: string;
  addresses: readonly Address[];
  contacts: readonly Contact[];
  bankAccounts: readonly BankAccountInfo[];
  relationships: PartyRelationships;
  metadata: Record<string, unknown>;
};

export async function insertNonSelfParty(
  tx: TenantTx,
  data: NonSelfPartyInsertData,
): Promise<PartyId> {
  const inserted = await tx
    .insert(parties)
    .values({
      tenantId: data.tenantId,
      legalEntityId: data.legalEntityId,
      type: data.type,
      legalName: data.legalName,
      displayName: data.displayName,
      addresses: data.addresses,
      contacts: data.contacts,
      bankAccounts: data.bankAccounts,
      relationships: data.relationships,
      metadata: data.metadata,
    })
    .returning({ id: parties.id });
  const row = inserted[0];
  if (!row) {
    throw new Error('insertNonSelfParty: returning() yielded no row');
  }
  return row.id;
}

/**
 * Insert one `party_tax_ids` row. Used by `createParty` for initial
 * tax_ids and by `addPartyTaxId` for individual additions. Throws on
 * unique-constraint violation; callers translate that to a typed
 * domain error via `translatePartyTaxIdUniqueViolation`.
 */
export type PartyTaxIdInsertData = {
  tenantId: string;
  legalEntityId: LegalEntityId;
  partyId: PartyId;
  partyType: PartyTaxIdPartyType;
  kind: PartyTaxIdKind;
  value: string;
  country: string | null;
};

export async function insertPartyTaxId(
  tx: TenantTx,
  data: PartyTaxIdInsertData,
): Promise<PartyTaxId> {
  const inserted = await tx
    .insert(partyTaxIds)
    .values({
      tenantId: data.tenantId,
      legalEntityId: data.legalEntityId,
      partyId: data.partyId,
      partyType: data.partyType,
      kind: data.kind,
      value: data.value,
      country: data.country,
    })
    .returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertPartyTaxId: returning() yielded no row');
  }
  return rowToPartyTaxId(row);
}

/**
 * The unique index `party_tax_ids_legal_entity_oib_unique` enforces
 * "OIB unique within a LegalEntity for non-self Parties." Callers wrap
 * `insertPartyTaxId` with try/catch and run the error through this
 * helper, which returns `true` iff the error is the OIB-unique violation.
 *
 * Defined here (next to the inserts) so the constraint name lives in
 * exactly one place outside the migration SQL.
 */
export function isPartyTaxIdOibUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const record = e as Record<string, unknown>;
  return (
    record.code === '23505' && record.constraint_name === 'party_tax_ids_legal_entity_oib_unique'
  );
}

export async function findPartyTaxIdById(
  tx: TenantTx,
  id: PartyTaxIdId,
): Promise<PartyTaxId | null> {
  const rows = await tx.select().from(partyTaxIds).where(eq(partyTaxIds.id, id)).limit(1);
  const row = rows[0];
  return row ? rowToPartyTaxId(row) : null;
}

export async function deletePartyTaxId(tx: TenantTx, id: PartyTaxIdId): Promise<boolean> {
  const deleted = await tx
    .delete(partyTaxIds)
    .where(eq(partyTaxIds.id, id))
    .returning({ id: partyTaxIds.id });
  return deleted.length > 0;
}

/**
 * Apply a partial-update over the mutable subset of Party fields per
 * ADR 0013. Only keys present in `fields` are written; absent keys are
 * left untouched. jsonb fields replace wholesale (no merge), consistent
 * with ADR 0013's "callers wanting partial change to a jsonb field
 * read-modify-write the full new value" rule.
 *
 * Empty `fields` is a true no-op: no UPDATE is issued and `updated_at`
 * is preserved. Idempotency consumers (PATCH with empty body) rely on
 * this — see ADR 0013.
 */
export type UpdatablePartyRowFields = {
  displayName?: string;
  addresses?: readonly Address[];
  contacts?: readonly Contact[];
  bankAccounts?: readonly BankAccountInfo[];
  relationships?: PartyRelationships;
  metadata?: Record<string, unknown>;
};

export async function updatePartyFields(
  tx: TenantTx,
  id: PartyId,
  fields: UpdatablePartyRowFields,
): Promise<void> {
  // Build the SET payload only from keys actually present. We keep
  // `updated_at` in the SET so the column always advances when at least
  // one field is provided; for an empty input we skip the UPDATE
  // entirely to preserve the no-op contract.
  const set: Record<string, unknown> = {};
  if (fields.displayName !== undefined) set.displayName = fields.displayName;
  if (fields.addresses !== undefined) set.addresses = fields.addresses;
  if (fields.contacts !== undefined) set.contacts = fields.contacts;
  if (fields.bankAccounts !== undefined) set.bankAccounts = fields.bankAccounts;
  if (fields.relationships !== undefined) set.relationships = fields.relationships;
  if (fields.metadata !== undefined) set.metadata = fields.metadata;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;

  await tx.update(parties).set(set).where(eq(parties.id, id));
}

/**
 * Replace `parties.metadata` wholesale with `metadata`. Used by the
 * lifecycle services (`deactivateParty`, `reactivateParty`) which
 * read-modify-write `metadata.lifecycle_history` rather than building
 * jsonb expressions in SQL — ADR 0013's replace-not-merge rule applies
 * here too, and read-modify-write keeps the lifecycle helpers simple.
 *
 * Distinct from `updatePartyFields({ metadata })` so the lifecycle path
 * can also set `is_active` / `deactivated_at` in the same UPDATE.
 */
export async function replacePartyMetadata(
  tx: TenantTx,
  id: PartyId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx.update(parties).set({ metadata, updatedAt: sql`now()` }).where(eq(parties.id, id));
}

/**
 * Set `is_active = false`, `deactivated_at = now()`, and replace
 * metadata with the provided object (which the caller has already
 * extended with the new lifecycle_history entry). Single UPDATE so the
 * three columns advance together.
 */
export async function deactivatePartyRow(
  tx: TenantTx,
  id: PartyId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(parties)
    .set({
      isActive: false,
      deactivatedAt: sql`now()`,
      metadata,
      updatedAt: sql`now()`,
    })
    .where(eq(parties.id, id));
}

/**
 * Symmetric counterpart to `deactivatePartyRow`. Sets `is_active = true`,
 * clears `deactivated_at`, replaces metadata with the caller-supplied
 * value (already extended with the new lifecycle_history entry).
 */
export async function reactivatePartyRow(
  tx: TenantTx,
  id: PartyId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(parties)
    .set({
      isActive: true,
      deactivatedAt: null,
      metadata,
      updatedAt: sql`now()`,
    })
    .where(eq(parties.id, id));
}

/**
 * Pure helper that returns a new `metadata` object with the given
 * lifecycle entry appended to `metadata.lifecycle_history`. The existing
 * array (if any) is preserved by reference and a fresh array with the
 * appended entry is materialized; absent or non-array values get
 * initialized as a single-entry array.
 *
 * Read-modify-write in JS keeps the lifecycle services free of
 * jsonb-concat SQL fragments and consistent with ADR 0013's
 * replace-not-merge rule for jsonb writes. The pattern is a stopgap
 * until the dedicated audit-log entity lands (backlog).
 */
export function buildMetadataWithLifecycleEntry(
  metadata: Record<string, unknown>,
  entry: LifecycleHistoryEntry,
): Record<string, unknown> {
  const existing = metadata.lifecycle_history;
  const history = Array.isArray(existing) ? existing : [];
  return { ...metadata, lifecycle_history: [...history, entry] };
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

/**
 * Find a non-self Party by OIB within a LegalEntity. Joins
 * `party_tax_ids` to `parties` on `(party_id, kind='oib', value=oib)` and
 * filters by `legal_entity_id`. Matches the partial unique index
 * `party_tax_ids_legal_entity_oib_unique`, so at most one row is
 * returned.
 *
 * Self-Parties cannot have tax_id rows (DB CHECK on
 * `party_tax_ids.party_type`); the `ne(parties.type, 'self')` predicate
 * mirrors the index's WHERE clause for clarity.
 */
export async function findPartyByOib(
  tx: TenantTx,
  legalEntityId: LegalEntityId,
  oib: Oib,
): Promise<Party | null> {
  const rows = await tx
    .select()
    .from(parties)
    .innerJoin(
      partyTaxIds,
      and(
        eq(partyTaxIds.partyId, parties.id),
        eq(partyTaxIds.kind, 'oib'),
        eq(partyTaxIds.value, oib),
      ),
    )
    .where(and(eq(parties.legalEntityId, legalEntityId), ne(parties.type, 'self')))
    .limit(1);

  const joined = rows[0];
  if (!joined) return null;
  const partyRow = joined.parties;
  const taxIds = await fetchTaxIdsForParty(tx, partyRow.id);
  return rowToPartyExceptTaxIds(partyRow, taxIds);
}

/**
 * Filter set for `listParties`. Each field is independent and AND'd into
 * the WHERE clause. Tri-state booleans (`isCustomer`, etc.): present-true
 * filters in matches, present-false filters in non-matches, absent
 * applies no constraint. `includeSelf` and `includeInactive` default to
 * `false` (system-construct exclusion + active-only listings) per ADR 0014.
 *
 * `search` is the substring query against `legal_name` and `display_name`
 * via ILIKE + the trigram GIN index from migration 0006. The string is
 * assumed to be at least `SEARCH_MIN_LENGTH` characters; a runtime
 * assertion at the entry point catches bypass.
 */
export type PartyListFilters = {
  legalEntityId?: LegalEntityId;
  isCustomer?: boolean;
  isSupplier?: boolean;
  isEmployee?: boolean;
  isTaxAuthority?: boolean;
  isBank?: boolean;
  search?: string;
  includeSelf?: boolean;
  includeInactive?: boolean;
};

export type PartyCursor = {
  legalName: string;
  id: PartyId;
};

export type PartyPage = {
  parties: readonly Party[];
  nextCursor: PartyCursor | null;
};

export const SEARCH_MIN_LENGTH = 2;
export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

/**
 * Escape `\`, `_`, and `%` for use inside an ILIKE pattern. A literal `%`
 * in user input would otherwise become a wildcard, turning a search for
 * "100% pure" into a much broader match. Drizzle parameterizes the
 * resulting pattern, so the escaping is purely about LIKE semantics.
 */
function escapeIlikePattern(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/[_%]/g, '\\$&');
}

type RelationshipField =
  | 'is_customer'
  | 'is_supplier'
  | 'is_employee'
  | 'is_tax_authority'
  | 'is_bank';

function relationshipFilter(field: RelationshipField, value: boolean): SQL {
  // jsonb relationships shape is enforced by the DB CHECK plus the schema
  // default; the named keys are always present, so `->>` yields the string
  // 'true' or 'false'. Both `field` and `value` are bound as parameters.
  return sql`${parties.relationships}->>${field} = ${value ? 'true' : 'false'}`;
}

/**
 * Forward-paginated, filterable, searchable Party listing per ADR 0014.
 *
 * Fetch `limit + 1` rows; if the (limit+1)th came back, the `limit`-th
 * row's `(legalName, id)` becomes `nextCursor` and the (limit+1)th is
 * dropped from the response. The `(legalName, id) > (cursor.legalName,
 * cursor.id)` row-value comparison gives composite-tiebreaker pagination
 * stable under name collisions.
 *
 * Bulk hydration of tax_ids via `hydratePartiesWithTaxIds` keeps the
 * page cost at exactly two queries (parties + their tax_ids) regardless
 * of page size.
 */
export async function listParties(
  tx: TenantTx,
  filters: PartyListFilters,
  cursor: PartyCursor | null,
  limit: number,
): Promise<PartyPage> {
  if (filters.search !== undefined && filters.search.length < SEARCH_MIN_LENGTH) {
    throw new Error(
      `listParties: search must be at least ${SEARCH_MIN_LENGTH} characters; got ${filters.search.length}`,
    );
  }
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listParties: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [];

  if (filters.legalEntityId !== undefined) {
    conditions.push(eq(parties.legalEntityId, filters.legalEntityId));
  }
  if (filters.isCustomer !== undefined) {
    conditions.push(relationshipFilter('is_customer', filters.isCustomer));
  }
  if (filters.isSupplier !== undefined) {
    conditions.push(relationshipFilter('is_supplier', filters.isSupplier));
  }
  if (filters.isEmployee !== undefined) {
    conditions.push(relationshipFilter('is_employee', filters.isEmployee));
  }
  if (filters.isTaxAuthority !== undefined) {
    conditions.push(relationshipFilter('is_tax_authority', filters.isTaxAuthority));
  }
  if (filters.isBank !== undefined) {
    conditions.push(relationshipFilter('is_bank', filters.isBank));
  }
  if (!filters.includeSelf) {
    conditions.push(ne(parties.type, 'self'));
  }
  if (!filters.includeInactive) {
    conditions.push(eq(parties.isActive, true));
  }
  if (filters.search !== undefined) {
    const pattern = `%${escapeIlikePattern(filters.search)}%`;
    const searchClause = or(ilike(parties.legalName, pattern), ilike(parties.displayName, pattern));
    if (searchClause !== undefined) conditions.push(searchClause);
  }
  if (cursor !== null) {
    conditions.push(
      sql`(${parties.legalName}, ${parties.id}) > (${cursor.legalName}, ${cursor.id})`,
    );
  }

  const rows = await tx
    .select()
    .from(parties)
    .where(and(...conditions))
    .orderBy(parties.legalName, parties.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = await hydratePartiesWithTaxIds(tx, pageRows);

  if (!hasMore) {
    return { parties: hydrated, nextCursor: null };
  }
  const lastRow = pageRows[pageRows.length - 1];
  if (!lastRow) {
    // Unreachable: hasMore implies pageRows.length === limit ≥ 1. The
    // narrowing keeps the type checker honest under noUncheckedIndexedAccess.
    return { parties: hydrated, nextCursor: null };
  }
  return {
    parties: hydrated,
    nextCursor: { legalName: lastRow.legalName, id: lastRow.id },
  };
}
