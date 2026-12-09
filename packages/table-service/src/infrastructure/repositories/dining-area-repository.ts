import type { BusinessUnitId, DiningAreaId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, eq, sql } from 'drizzle-orm';
import { type DiningArea, rowToDiningArea } from '../../domain/dining-area.js';
import { diningAreas } from '../db/tables/dining-areas.js';

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

export type DiningAreaInsertData = {
  tenantId: string;
  businessUnitId: BusinessUnitId;
  name: string;
  sortOrder: number;
  metadata: Record<string, unknown>;
};

/**
 * Insert a DiningArea row; the database generates the id. Throws on
 * `dining_areas_unit_name_unique`, which the service translates.
 */
export async function insertDiningArea(
  tx: TenantTx,
  data: DiningAreaInsertData,
): Promise<DiningArea> {
  const inserted = await tx.insert(diningAreas).values(data).returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertDiningArea: returning() yielded no row');
  }
  return rowToDiningArea(row);
}

/**
 * The area with this id **in this business unit**, active or not. An
 * area of another business unit is not found: every read is scoped to
 * the unit named in the request path.
 */
export async function findDiningAreaById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: DiningAreaId,
): Promise<DiningArea | null> {
  const rows = await tx
    .select()
    .from(diningAreas)
    .where(and(eq(diningAreas.id, id), eq(diningAreas.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToDiningArea(row) : null;
}

/**
 * The same, with the row locked until the transaction ends. Taken
 * before a table is put into the area and before the area is
 * deactivated, so that the two cannot pass each other.
 */
export async function lockDiningAreaById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: DiningAreaId,
): Promise<DiningArea | null> {
  const rows = await tx
    .select()
    .from(diningAreas)
    .where(and(eq(diningAreas.id, id), eq(diningAreas.businessUnitId, businessUnitId)))
    .limit(1)
    .for('update');
  const row = rows[0];
  return row ? rowToDiningArea(row) : null;
}

export type UpdatableDiningAreaRowFields = {
  name?: string;
  sortOrder?: number;
  metadata?: Record<string, unknown>;
};

/** Partial update over the mutable fields (ADR 0013). Empty input issues no UPDATE. */
export async function updateDiningAreaFields(
  tx: TenantTx,
  id: DiningAreaId,
  fields: UpdatableDiningAreaRowFields,
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (fields.name !== undefined) set.name = fields.name;
  if (fields.sortOrder !== undefined) set.sortOrder = fields.sortOrder;
  if (fields.metadata !== undefined) set.metadata = fields.metadata;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;

  await tx.update(diningAreas).set(set).where(eq(diningAreas.id, id));
}

/**
 * Move the lifecycle state and replace `metadata` in one UPDATE.
 * `isActive: null` leaves the state alone and only records `metadata`
 * (a repeated call that carried a reason).
 */
export async function writeDiningAreaLifecycle(
  tx: TenantTx,
  id: DiningAreaId,
  isActive: boolean | null,
  metadata: Record<string, unknown>,
): Promise<void> {
  const set: Record<string, unknown> = { metadata, updatedAt: sql`now()` };
  if (isActive !== null) {
    set.isActive = isActive;
    set.deactivatedAt = isActive ? null : sql`now()`;
  }
  await tx.update(diningAreas).set(set).where(eq(diningAreas.id, id));
}

export function isDiningAreaNameUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'dining_areas_unit_name_unique';
}

// ---------------------------------------------------------------------------
// Listing.
// ---------------------------------------------------------------------------

export type DiningAreaListFilters = {
  includeInactive?: boolean;
};

export type DiningAreaCursor = {
  name: string;
  id: DiningAreaId;
};

export type DiningAreaPage = {
  diningAreas: readonly DiningArea[];
  nextCursor: DiningAreaCursor | null;
};

/**
 * The areas of one business unit, forward-paginated per ADR 0014 and
 * ordered by `(name, id)`. Inactive areas are left out unless
 * `includeInactive` is set. `sortOrder` is returned for the client to
 * order by; the cursor stays on the name so paging is stable when
 * someone reorders areas between pages.
 */
export async function listDiningAreas(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  filters: DiningAreaListFilters,
  cursor: DiningAreaCursor | null,
  limit: number,
): Promise<DiningAreaPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listDiningAreas: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [eq(diningAreas.businessUnitId, businessUnitId)];
  if (!filters.includeInactive) {
    conditions.push(eq(diningAreas.isActive, true));
  }
  if (cursor !== null) {
    conditions.push(sql`(${diningAreas.name}, ${diningAreas.id}) > (${cursor.name}, ${cursor.id})`);
  }

  const rows = await tx
    .select()
    .from(diningAreas)
    .where(and(...conditions))
    .orderBy(diningAreas.name, diningAreas.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToDiningArea);

  const lastRow = pageRows[pageRows.length - 1];
  if (!hasMore || !lastRow) {
    return { diningAreas: hydrated, nextCursor: null };
  }
  return { diningAreas: hydrated, nextCursor: { name: lastRow.name, id: lastRow.id } };
}

/**
 * Every active area of a business unit, in the order a screen shows
 * them: by `sortOrder`, then name. Not paginated: the floor is read
 * whole, and a venue has a handful of areas.
 */
export async function listActiveDiningAreas(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<DiningArea[]> {
  const rows = await tx
    .select()
    .from(diningAreas)
    .where(and(eq(diningAreas.businessUnitId, businessUnitId), eq(diningAreas.isActive, true)))
    .orderBy(diningAreas.sortOrder, diningAreas.name, diningAreas.id);
  return rows.map(rowToDiningArea);
}
