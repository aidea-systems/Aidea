import type { BusinessUnitId, DiningAreaId, DiningTableId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, count, eq, sql } from 'drizzle-orm';
import {
  type DiningTable,
  type DiningTableShape,
  type TablePosition,
  rowToDiningTable,
} from '../../domain/dining-table.js';
import { diningTables } from '../db/tables/dining-tables.js';
import { MAX_LIST_LIMIT } from './dining-area-repository.js';

export type DiningTableInsertData = {
  tenantId: string;
  businessUnitId: BusinessUnitId;
  diningAreaId: DiningAreaId;
  label: string;
  seats: number;
  sortOrder: number;
  shape: DiningTableShape;
  position: TablePosition | null;
  metadata: Record<string, unknown>;
};

/**
 * Insert a DiningTable row; the database generates the id. Throws on
 * `dining_tables_unit_label_unique`, which the service translates.
 */
export async function insertDiningTable(
  tx: TenantTx,
  data: DiningTableInsertData,
): Promise<DiningTable> {
  const { position, ...columns } = data;
  const inserted = await tx
    .insert(diningTables)
    .values({ ...columns, planX: position?.x ?? null, planY: position?.y ?? null })
    .returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertDiningTable: returning() yielded no row');
  }
  return rowToDiningTable(row);
}

/** The table with this id **in this business unit**, active or not. */
export async function findDiningTableById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: DiningTableId,
): Promise<DiningTable | null> {
  const rows = await tx
    .select()
    .from(diningTables)
    .where(and(eq(diningTables.id, id), eq(diningTables.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToDiningTable(row) : null;
}

/**
 * The same, with the row locked until the transaction ends.
 *
 * **Every write to a table's tab starts here** (docs/modules/
 * table-service.md, "Locks"): putting something on, taking something
 * off, paying, and deactivating the table. Whoever holds the row is the
 * only one looking at and changing that table's tab, which is what
 * makes "one open tab per table" and "no more taken off than is there"
 * safe to check and then act on.
 */
export async function lockDiningTableById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: DiningTableId,
): Promise<DiningTable | null> {
  const rows = await tx
    .select()
    .from(diningTables)
    .where(and(eq(diningTables.id, id), eq(diningTables.businessUnitId, businessUnitId)))
    .limit(1)
    .for('update');
  const row = rows[0];
  return row ? rowToDiningTable(row) : null;
}

export type UpdatableDiningTableRowFields = {
  diningAreaId?: DiningAreaId;
  label?: string;
  seats?: number;
  sortOrder?: number;
  shape?: DiningTableShape;
  /** `null` takes the table off the plan. */
  position?: TablePosition | null;
  metadata?: Record<string, unknown>;
};

/** Partial update over the mutable fields (ADR 0013). Empty input issues no UPDATE. */
export async function updateDiningTableFields(
  tx: TenantTx,
  id: DiningTableId,
  fields: UpdatableDiningTableRowFields,
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (fields.diningAreaId !== undefined) set.diningAreaId = fields.diningAreaId;
  if (fields.label !== undefined) set.label = fields.label;
  if (fields.seats !== undefined) set.seats = fields.seats;
  if (fields.sortOrder !== undefined) set.sortOrder = fields.sortOrder;
  if (fields.shape !== undefined) set.shape = fields.shape;
  if (fields.position !== undefined) {
    set.planX = fields.position?.x ?? null;
    set.planY = fields.position?.y ?? null;
  }
  if (fields.metadata !== undefined) set.metadata = fields.metadata;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;

  await tx.update(diningTables).set(set).where(eq(diningTables.id, id));
}

/** Move the lifecycle state and replace `metadata` in one UPDATE. See `writeDiningAreaLifecycle`. */
export async function writeDiningTableLifecycle(
  tx: TenantTx,
  id: DiningTableId,
  isActive: boolean | null,
  metadata: Record<string, unknown>,
): Promise<void> {
  const set: Record<string, unknown> = { metadata, updatedAt: sql`now()` };
  if (isActive !== null) {
    set.isActive = isActive;
    set.deactivatedAt = isActive ? null : sql`now()`;
  }
  await tx.update(diningTables).set(set).where(eq(diningTables.id, id));
}

/** How many active tables stand in an area. An area with any cannot be deactivated. */
export async function countActiveTablesInArea(
  tx: TenantTx,
  diningAreaId: DiningAreaId,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(diningTables)
    .where(and(eq(diningTables.diningAreaId, diningAreaId), eq(diningTables.isActive, true)));
  return rows[0]?.n ?? 0;
}

export function isDiningTableLabelUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'dining_tables_unit_label_unique';
}

// ---------------------------------------------------------------------------
// Listing.
// ---------------------------------------------------------------------------

export type DiningTableListFilters = {
  diningAreaId?: DiningAreaId;
  includeInactive?: boolean;
};

export type DiningTableCursor = {
  label: string;
  id: DiningTableId;
};

export type DiningTablePage = {
  diningTables: readonly DiningTable[];
  nextCursor: DiningTableCursor | null;
};

/**
 * The tables of one business unit, forward-paginated per ADR 0014 and
 * ordered by `(label, id)`. Inactive tables are left out unless
 * `includeInactive` is set.
 */
export async function listDiningTables(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  filters: DiningTableListFilters,
  cursor: DiningTableCursor | null,
  limit: number,
): Promise<DiningTablePage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listDiningTables: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [eq(diningTables.businessUnitId, businessUnitId)];
  if (filters.diningAreaId !== undefined) {
    conditions.push(eq(diningTables.diningAreaId, filters.diningAreaId));
  }
  if (!filters.includeInactive) {
    conditions.push(eq(diningTables.isActive, true));
  }
  if (cursor !== null) {
    conditions.push(
      sql`(${diningTables.label}, ${diningTables.id}) > (${cursor.label}, ${cursor.id})`,
    );
  }

  const rows = await tx
    .select()
    .from(diningTables)
    .where(and(...conditions))
    .orderBy(diningTables.label, diningTables.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToDiningTable);

  const lastRow = pageRows[pageRows.length - 1];
  if (!hasMore || !lastRow) {
    return { diningTables: hydrated, nextCursor: null };
  }
  return { diningTables: hydrated, nextCursor: { label: lastRow.label, id: lastRow.id } };
}

/**
 * Every active table of a business unit, by `sortOrder`, then label.
 * Not paginated: the floor is read whole.
 */
export async function listActiveDiningTables(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<DiningTable[]> {
  const rows = await tx
    .select()
    .from(diningTables)
    .where(and(eq(diningTables.businessUnitId, businessUnitId), eq(diningTables.isActive, true)))
    .orderBy(diningTables.sortOrder, diningTables.label, diningTables.id);
  return rows.map(rowToDiningTable);
}
