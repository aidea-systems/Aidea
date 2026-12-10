import type { BusinessUnitId, RatePlanId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, eq, sql } from 'drizzle-orm';
import { type RatePlan, rowToRatePlan } from '../../domain/rate-plan.js';
import { roomRatePlans } from '../db/tables/room-rate-plans.js';
import { MAX_LIST_LIMIT } from './room-type-repository.js';

export type RatePlanInsertData = {
  tenantId: string;
  businessUnitId: BusinessUnitId;
  name: string;
  includes: string | null;
  adjustmentBp: number;
  sortOrder: number;
  metadata: Record<string, unknown>;
};

/**
 * Insert a RatePlan row; the database generates the id. Throws on
 * `room_rate_plans_unit_name_unique`, which the service translates.
 */
export async function insertRatePlan(tx: TenantTx, data: RatePlanInsertData): Promise<RatePlan> {
  const inserted = await tx.insert(roomRatePlans).values(data).returning();
  const row = inserted[0];
  if (!row) throw new Error('insertRatePlan: returning() yielded no row');
  return rowToRatePlan(row);
}

/** The rate plan with this id **in this business unit**, active or not. */
export async function findRatePlanById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: RatePlanId,
): Promise<RatePlan | null> {
  const rows = await tx
    .select()
    .from(roomRatePlans)
    .where(and(eq(roomRatePlans.id, id), eq(roomRatePlans.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToRatePlan(row) : null;
}

export type UpdatableRatePlanRowFields = {
  name?: string;
  includes?: string | null;
  adjustmentBp?: number;
  sortOrder?: number;
  metadata?: Record<string, unknown>;
};

/** Partial update over the mutable fields (ADR 0013). Empty input issues no UPDATE. */
export async function updateRatePlanFields(
  tx: TenantTx,
  id: RatePlanId,
  fields: UpdatableRatePlanRowFields,
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (fields.name !== undefined) set.name = fields.name;
  if (fields.includes !== undefined) set.includes = fields.includes;
  if (fields.adjustmentBp !== undefined) set.adjustmentBp = fields.adjustmentBp;
  if (fields.sortOrder !== undefined) set.sortOrder = fields.sortOrder;
  if (fields.metadata !== undefined) set.metadata = fields.metadata;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;
  await tx.update(roomRatePlans).set(set).where(eq(roomRatePlans.id, id));
}

/** Move the lifecycle state and replace `metadata` in one UPDATE. See `writeRoomTypeLifecycle`. */
export async function writeRatePlanLifecycle(
  tx: TenantTx,
  id: RatePlanId,
  isActive: boolean | null,
  metadata: Record<string, unknown>,
): Promise<void> {
  const set: Record<string, unknown> = { metadata, updatedAt: sql`now()` };
  if (isActive !== null) {
    set.isActive = isActive;
    set.deactivatedAt = isActive ? null : sql`now()`;
  }
  await tx.update(roomRatePlans).set(set).where(eq(roomRatePlans.id, id));
}

export function isRatePlanNameUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'room_rate_plans_unit_name_unique';
}

export type RatePlanListFilters = { includeInactive?: boolean };
export type RatePlanCursor = { name: string; id: RatePlanId };
export type RatePlanPage = {
  ratePlans: readonly RatePlan[];
  nextCursor: RatePlanCursor | null;
};

/** The rate plans of one business unit, forward-paginated per ADR 0014 on `(name, id)`. */
export async function listRatePlans(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  filters: RatePlanListFilters,
  cursor: RatePlanCursor | null,
  limit: number,
): Promise<RatePlanPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listRatePlans: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }
  const conditions: SQL[] = [eq(roomRatePlans.businessUnitId, businessUnitId)];
  if (!filters.includeInactive) conditions.push(eq(roomRatePlans.isActive, true));
  if (cursor !== null) {
    conditions.push(
      sql`(${roomRatePlans.name}, ${roomRatePlans.id}) > (${cursor.name}, ${cursor.id})`,
    );
  }
  const rows = await tx
    .select()
    .from(roomRatePlans)
    .where(and(...conditions))
    .orderBy(roomRatePlans.name, roomRatePlans.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];
  return {
    ratePlans: pageRows.map(rowToRatePlan),
    nextCursor: hasMore && lastRow ? { name: lastRow.name, id: lastRow.id } : null,
  };
}

/** Every active rate plan of a business unit, by `sortOrder`, then name. Not paginated. */
export async function listActiveRatePlans(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<RatePlan[]> {
  const rows = await tx
    .select()
    .from(roomRatePlans)
    .where(and(eq(roomRatePlans.businessUnitId, businessUnitId), eq(roomRatePlans.isActive, true)))
    .orderBy(roomRatePlans.sortOrder, roomRatePlans.name, roomRatePlans.id);
  return rows.map(rowToRatePlan);
}
