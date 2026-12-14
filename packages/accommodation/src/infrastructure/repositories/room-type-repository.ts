import type { BusinessUnitId, Money, RoomTypeId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, eq, sql } from 'drizzle-orm';
import { type RoomType, rowToRoomType } from '../../domain/room-type.js';
import { roomTypes } from '../db/tables/room-types.js';

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

export type RoomTypeInsertData = {
  tenantId: string;
  businessUnitId: BusinessUnitId;
  name: string;
  capacity: number;
  rate: Money;
  sortOrder: number;
  metadata: Record<string, unknown>;
};

/**
 * Insert a RoomType row; the database generates the id. Throws on
 * `room_types_unit_name_unique`, which the service translates.
 */
export async function insertRoomType(tx: TenantTx, data: RoomTypeInsertData): Promise<RoomType> {
  const inserted = await tx
    .insert(roomTypes)
    .values({
      tenantId: data.tenantId,
      businessUnitId: data.businessUnitId,
      name: data.name,
      capacity: data.capacity,
      rateAmount: data.rate.amount,
      rateCurrency: data.rate.currency,
      sortOrder: data.sortOrder,
      metadata: data.metadata,
    })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error('insertRoomType: returning() yielded no row');
  return rowToRoomType(row);
}

/**
 * The room type with this id **in this business unit**, active or not.
 * A type of another business unit is not found: every read is scoped to
 * the unit named in the request path.
 */
export async function findRoomTypeById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: RoomTypeId,
): Promise<RoomType | null> {
  const rows = await tx
    .select()
    .from(roomTypes)
    .where(and(eq(roomTypes.id, id), eq(roomTypes.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToRoomType(row) : null;
}

export type UpdatableRoomTypeRowFields = {
  name?: string;
  capacity?: number;
  rate?: Money;
  sortOrder?: number;
  metadata?: Record<string, unknown>;
};

/** Partial update over the mutable fields (ADR 0013). Empty input issues no UPDATE. */
export async function updateRoomTypeFields(
  tx: TenantTx,
  id: RoomTypeId,
  fields: UpdatableRoomTypeRowFields,
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (fields.name !== undefined) set.name = fields.name;
  if (fields.capacity !== undefined) set.capacity = fields.capacity;
  if (fields.rate !== undefined) {
    set.rateAmount = fields.rate.amount;
    set.rateCurrency = fields.rate.currency;
  }
  if (fields.sortOrder !== undefined) set.sortOrder = fields.sortOrder;
  if (fields.metadata !== undefined) set.metadata = fields.metadata;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;
  await tx.update(roomTypes).set(set).where(eq(roomTypes.id, id));
}

/**
 * Move the lifecycle state and replace `metadata` in one UPDATE.
 * `isActive: null` leaves the state alone and only records `metadata`
 * (a repeated call that carried a reason).
 */
export async function writeRoomTypeLifecycle(
  tx: TenantTx,
  id: RoomTypeId,
  isActive: boolean | null,
  metadata: Record<string, unknown>,
): Promise<void> {
  const set: Record<string, unknown> = { metadata, updatedAt: sql`now()` };
  if (isActive !== null) {
    set.isActive = isActive;
    set.deactivatedAt = isActive ? null : sql`now()`;
  }
  await tx.update(roomTypes).set(set).where(eq(roomTypes.id, id));
}

export function isRoomTypeNameUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'room_types_unit_name_unique';
}

export type RoomTypeListFilters = { includeInactive?: boolean };
export type RoomTypeCursor = { name: string; id: RoomTypeId };
export type RoomTypePage = {
  roomTypes: readonly RoomType[];
  nextCursor: RoomTypeCursor | null;
};

/**
 * The room types of one business unit, forward-paginated per ADR 0014
 * and ordered by `(name, id)`. Inactive types are left out unless
 * `includeInactive` is set.
 */
export async function listRoomTypes(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  filters: RoomTypeListFilters,
  cursor: RoomTypeCursor | null,
  limit: number,
): Promise<RoomTypePage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listRoomTypes: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }
  const conditions: SQL[] = [eq(roomTypes.businessUnitId, businessUnitId)];
  if (!filters.includeInactive) conditions.push(eq(roomTypes.isActive, true));
  if (cursor !== null) {
    conditions.push(sql`(${roomTypes.name}, ${roomTypes.id}) > (${cursor.name}, ${cursor.id})`);
  }
  const rows = await tx
    .select()
    .from(roomTypes)
    .where(and(...conditions))
    .orderBy(roomTypes.name, roomTypes.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];
  return {
    roomTypes: pageRows.map(rowToRoomType),
    nextCursor: hasMore && lastRow ? { name: lastRow.name, id: lastRow.id } : null,
  };
}

/** Every active room type of a business unit, by `sortOrder`, then name. Not paginated. */
export async function listActiveRoomTypes(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<RoomType[]> {
  const rows = await tx
    .select()
    .from(roomTypes)
    .where(and(eq(roomTypes.businessUnitId, businessUnitId), eq(roomTypes.isActive, true)))
    .orderBy(roomTypes.sortOrder, roomTypes.name, roomTypes.id);
  return rows.map(rowToRoomType);
}

/** Every room type of a business unit, in use or not. For naming the type of a room that may be out of use. */
export async function listRoomTypesOfUnit(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<RoomType[]> {
  const rows = await tx
    .select()
    .from(roomTypes)
    .where(eq(roomTypes.businessUnitId, businessUnitId));
  return rows.map(rowToRoomType);
}
