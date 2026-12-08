import type { BusinessUnitId, LegalEntityId, TimeZone } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, eq, sql } from 'drizzle-orm';
import {
  type BusinessUnit,
  type UpdatableBusinessUnitFields,
  rowToBusinessUnit,
} from '../../domain/business-unit.js';
import type { Industry } from '../../domain/industry.js';
import { businessUnits } from '../db/tables/business-units.js';

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

export type BusinessUnitInsertData = {
  tenantId: string;
  legalEntityId: LegalEntityId;
  name: string;
  industry: Industry;
  parentUnitId: BusinessUnitId | null;
  city: string | null;
  address: string | null;
  businessDayStartHour: number;
  timeZone: TimeZone;
  metadata: Record<string, unknown>;
};

/**
 * Insert a BusinessUnit row; the database generates the id. Returns the
 * hydrated domain object.
 *
 * Throws on `business_units_tenant_name_unique` (name taken in this
 * tenant), `business_units_legal_entity_fk` (no such legal entity) and
 * `business_units_name_check` (name not trimmed, empty or too long).
 * Services translate the first two with the helpers below; the third is
 * a caller bug and is left to propagate.
 */
export async function insertBusinessUnit(
  tx: TenantTx,
  data: BusinessUnitInsertData,
): Promise<BusinessUnit> {
  const inserted = await tx
    .insert(businessUnits)
    .values({
      tenantId: data.tenantId,
      legalEntityId: data.legalEntityId,
      name: data.name,
      industry: data.industry,
      parentUnitId: data.parentUnitId,
      city: data.city,
      address: data.address,
      businessDayStartHour: data.businessDayStartHour,
      timeZone: data.timeZone,
      metadata: data.metadata,
    })
    .returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertBusinessUnit: returning() yielded no row');
  }
  return rowToBusinessUnit(row);
}

export async function findBusinessUnitById(
  tx: TenantTx,
  id: BusinessUnitId,
): Promise<BusinessUnit | null> {
  const rows = await tx.select().from(businessUnits).where(eq(businessUnits.id, id)).limit(1);
  const row = rows[0];
  return row ? rowToBusinessUnit(row) : null;
}

/**
 * Like `findBusinessUnitById`, but takes a row lock (`FOR UPDATE`) that is
 * held until the transaction ends. Operations that read a unit's state
 * and then write something that depends on it - the module switches -
 * start with this so that two of them on the same unit run one after the
 * other.
 */
export async function lockBusinessUnitById(
  tx: TenantTx,
  id: BusinessUnitId,
): Promise<BusinessUnit | null> {
  const rows = await tx
    .select()
    .from(businessUnits)
    .where(eq(businessUnits.id, id))
    .limit(1)
    .for('update');
  const row = rows[0];
  return row ? rowToBusinessUnit(row) : null;
}

/**
 * Partial update over the mutable fields (ADR 0013). Empty input issues
 * no UPDATE. For `city` and `address`, `null` clears the value and
 * leaving the key out keeps it.
 */
export async function updateBusinessUnitFields(
  tx: TenantTx,
  id: BusinessUnitId,
  fields: Partial<UpdatableBusinessUnitFields>,
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (fields.name !== undefined) set.name = fields.name;
  if (fields.industry !== undefined) set.industry = fields.industry;
  if (fields.city !== undefined) set.city = fields.city;
  if (fields.address !== undefined) set.address = fields.address;
  if (fields.businessDayStartHour !== undefined) {
    set.businessDayStartHour = fields.businessDayStartHour;
  }
  if (fields.timeZone !== undefined) set.timeZone = fields.timeZone;
  if (fields.metadata !== undefined) set.metadata = fields.metadata;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;

  await tx.update(businessUnits).set(set).where(eq(businessUnits.id, id));
}

/**
 * Replace `metadata` wholesale without touching the lifecycle columns.
 * Used when a lifecycle call finds the unit already in the target state
 * but carries a reason worth recording.
 */
export async function replaceBusinessUnitMetadata(
  tx: TenantTx,
  id: BusinessUnitId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(businessUnits)
    .set({ metadata, updatedAt: sql`now()` })
    .where(eq(businessUnits.id, id));
}

export async function deactivateBusinessUnitRow(
  tx: TenantTx,
  id: BusinessUnitId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(businessUnits)
    .set({ isActive: false, deactivatedAt: sql`now()`, metadata, updatedAt: sql`now()` })
    .where(eq(businessUnits.id, id));
}

export async function reactivateBusinessUnitRow(
  tx: TenantTx,
  id: BusinessUnitId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(businessUnits)
    .set({ isActive: true, deactivatedAt: null, metadata, updatedAt: sql`now()` })
    .where(eq(businessUnits.id, id));
}

// ---------------------------------------------------------------------------
// PG error translators. The constraints are named in migration 0000, which
// makes matching on code + constraint name reliable.
// ---------------------------------------------------------------------------

export function isBusinessUnitNameUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'business_units_tenant_name_unique';
}

export function isBusinessUnitLegalEntityFkViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23503' && r.constraint_name === 'business_units_legal_entity_fk';
}

// ---------------------------------------------------------------------------
// Listing.
// ---------------------------------------------------------------------------

export type BusinessUnitListFilters = {
  legalEntityId?: LegalEntityId;
  includeInactive?: boolean;
};

export type BusinessUnitCursor = {
  name: string;
  id: BusinessUnitId;
};

export type BusinessUnitPage = {
  businessUnits: readonly BusinessUnit[];
  nextCursor: BusinessUnitCursor | null;
};

/**
 * Forward-paginated listing per ADR 0014, ordered by `(name, id)`.
 * Inactive units are left out unless `includeInactive` is set.
 *
 * No search filter: a tenant has a handful of business units, and the
 * caller can filter that list itself.
 */
export async function listBusinessUnits(
  tx: TenantTx,
  filters: BusinessUnitListFilters,
  cursor: BusinessUnitCursor | null,
  limit: number,
): Promise<BusinessUnitPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listBusinessUnits: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [];
  if (filters.legalEntityId !== undefined) {
    conditions.push(eq(businessUnits.legalEntityId, filters.legalEntityId));
  }
  if (!filters.includeInactive) {
    conditions.push(eq(businessUnits.isActive, true));
  }
  if (cursor !== null) {
    conditions.push(
      sql`(${businessUnits.name}, ${businessUnits.id}) > (${cursor.name}, ${cursor.id})`,
    );
  }

  const rows = await tx
    .select()
    .from(businessUnits)
    .where(and(...conditions))
    .orderBy(businessUnits.name, businessUnits.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToBusinessUnit);

  const lastRow = pageRows[pageRows.length - 1];
  if (!hasMore || !lastRow) {
    return { businessUnits: hydrated, nextCursor: null };
  }
  return { businessUnits: hydrated, nextCursor: { name: lastRow.name, id: lastRow.id } };
}
