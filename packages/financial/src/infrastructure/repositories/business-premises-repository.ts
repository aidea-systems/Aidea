import type { BusinessPremisesCode, BusinessPremisesId, LegalEntityId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, eq, sql } from 'drizzle-orm';
import {
  type BusinessPremises,
  type PremisesAddress,
  rowToBusinessPremises,
} from '../../domain/business-premises.js';
import { businessPremises } from '../db/tables/business-premises.js';

const MAX_LIST_LIMIT = 200;

export type BusinessPremisesInsertData = {
  tenantId: string;
  legalEntityId: LegalEntityId;
  code: BusinessPremisesCode;
  name: string;
  address: PremisesAddress;
  metadata: Record<string, unknown>;
};

/**
 * Insert a BusinessPremises row; the database generates the id.
 *
 * Throws on `business_premises_legal_entity_code_unique` (code taken in
 * this legal entity), which the service translates. The CHECKs (code
 * format, name, address) cannot fire after the service's typed input
 * and the HTTP layer's trimming; if one does, it is a caller bug and
 * propagates.
 */
export async function insertBusinessPremises(
  tx: TenantTx,
  data: BusinessPremisesInsertData,
): Promise<BusinessPremises> {
  const inserted = await tx
    .insert(businessPremises)
    .values({
      tenantId: data.tenantId,
      legalEntityId: data.legalEntityId,
      code: data.code,
      name: data.name,
      addressStreet: data.address.street,
      addressPostalCode: data.address.postalCode,
      addressCity: data.address.city,
      addressCountry: data.address.country,
      metadata: data.metadata,
    })
    .returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertBusinessPremises: returning() yielded no row');
  }
  return rowToBusinessPremises(row);
}

/** Active or not: callers that care check `isActive`. */
export async function findBusinessPremisesById(
  tx: TenantTx,
  id: BusinessPremisesId,
): Promise<BusinessPremises | null> {
  const rows = await tx.select().from(businessPremises).where(eq(businessPremises.id, id)).limit(1);
  const row = rows[0];
  return row ? rowToBusinessPremises(row) : null;
}

export type UpdatableBusinessPremisesRowFields = {
  name?: string;
  address?: PremisesAddress;
  metadata?: Record<string, unknown>;
};

/** Partial update over the mutable fields (ADR 0013). Empty input issues no UPDATE. */
export async function updateBusinessPremisesFields(
  tx: TenantTx,
  id: BusinessPremisesId,
  fields: UpdatableBusinessPremisesRowFields,
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (fields.name !== undefined) set.name = fields.name;
  if (fields.address !== undefined) {
    set.addressStreet = fields.address.street;
    set.addressPostalCode = fields.address.postalCode;
    set.addressCity = fields.address.city;
    set.addressCountry = fields.address.country;
  }
  if (fields.metadata !== undefined) set.metadata = fields.metadata;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;

  await tx.update(businessPremises).set(set).where(eq(businessPremises.id, id));
}

/** Replace `metadata` wholesale without touching the lifecycle columns. */
export async function replaceBusinessPremisesMetadata(
  tx: TenantTx,
  id: BusinessPremisesId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(businessPremises)
    .set({ metadata, updatedAt: sql`now()` })
    .where(eq(businessPremises.id, id));
}

export async function deactivateBusinessPremisesRow(
  tx: TenantTx,
  id: BusinessPremisesId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(businessPremises)
    .set({ isActive: false, deactivatedAt: sql`now()`, metadata, updatedAt: sql`now()` })
    .where(eq(businessPremises.id, id));
}

export async function reactivateBusinessPremisesRow(
  tx: TenantTx,
  id: BusinessPremisesId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(businessPremises)
    .set({ isActive: true, deactivatedAt: null, metadata, updatedAt: sql`now()` })
    .where(eq(businessPremises.id, id));
}

/** PG error translator; the constraint is named in migration 0018. */
export function isBusinessPremisesCodeUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'business_premises_legal_entity_code_unique';
}

// ---------------------------------------------------------------------------
// Listing.
// ---------------------------------------------------------------------------

export type BusinessPremisesListFilters = {
  legalEntityId?: LegalEntityId;
  includeInactive?: boolean;
};

export type BusinessPremisesCursor = {
  name: string;
  id: BusinessPremisesId;
};

export type BusinessPremisesPage = {
  businessPremises: readonly BusinessPremises[];
  nextCursor: BusinessPremisesCursor | null;
};

/**
 * Forward-paginated listing per ADR 0014, ordered by `(name, id)`.
 * Inactive premises are left out unless `includeInactive` is set. No
 * search filter: a legal entity has a handful of premises.
 */
export async function listBusinessPremises(
  tx: TenantTx,
  filters: BusinessPremisesListFilters,
  cursor: BusinessPremisesCursor | null,
  limit: number,
): Promise<BusinessPremisesPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listBusinessPremises: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [];
  if (filters.legalEntityId !== undefined) {
    conditions.push(eq(businessPremises.legalEntityId, filters.legalEntityId));
  }
  if (!filters.includeInactive) {
    conditions.push(eq(businessPremises.isActive, true));
  }
  if (cursor !== null) {
    conditions.push(
      sql`(${businessPremises.name}, ${businessPremises.id}) > (${cursor.name}, ${cursor.id})`,
    );
  }

  const rows = await tx
    .select()
    .from(businessPremises)
    .where(and(...conditions))
    .orderBy(businessPremises.name, businessPremises.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToBusinessPremises);

  const lastRow = pageRows[pageRows.length - 1];
  if (!hasMore || !lastRow) {
    return { businessPremises: hydrated, nextCursor: null };
  }
  return { businessPremises: hydrated, nextCursor: { name: lastRow.name, id: lastRow.id } };
}
