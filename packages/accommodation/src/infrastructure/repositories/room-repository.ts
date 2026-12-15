import type { BusinessUnitId, RoomId, RoomReservationId, RoomTypeId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import {
  type SQL,
  and,
  count,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  ne,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { HOLDING_STATUSES } from '../../domain/reservation.js';
import {
  type Room,
  type RoomHousekeepingStatus,
  type RoomOutOfOrder,
  rowToRoom,
} from '../../domain/room.js';
import { roomReservations } from '../db/tables/room-reservations.js';
import { rooms } from '../db/tables/rooms.js';
import { MAX_LIST_LIMIT } from './room-type-repository.js';

/** Rooms in the order people expect: 2 before 10, 101 before 12A. */
const byNumber = [sql`char_length(${rooms.number})`, rooms.number, rooms.id] as const;

export type RoomInsertData = {
  tenantId: string;
  businessUnitId: BusinessUnitId;
  roomTypeId: RoomTypeId;
  number: string;
  floor: number;
  metadata: Record<string, unknown>;
};

/**
 * Insert a Room row; the database generates the id. Throws on
 * `rooms_unit_number_unique`, which the service translates.
 */
export async function insertRoom(tx: TenantTx, data: RoomInsertData): Promise<Room> {
  const inserted = await tx.insert(rooms).values(data).returning();
  const row = inserted[0];
  if (!row) throw new Error('insertRoom: returning() yielded no row');
  return rowToRoom(row);
}

/** The room with this id **in this business unit**, active or not. */
export async function findRoomById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: RoomId,
): Promise<Room | null> {
  const rows = await tx
    .select()
    .from(rooms)
    .where(and(eq(rooms.id, id), eq(rooms.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToRoom(row) : null;
}

export type UpdatableRoomRowFields = {
  number?: string;
  floor?: number;
  metadata?: Record<string, unknown>;
};

/** Partial update over the mutable fields (ADR 0013). Empty input issues no UPDATE. */
export async function updateRoomFields(
  tx: TenantTx,
  id: RoomId,
  fields: UpdatableRoomRowFields,
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (fields.number !== undefined) set.number = fields.number;
  if (fields.floor !== undefined) set.floor = fields.floor;
  if (fields.metadata !== undefined) set.metadata = fields.metadata;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;
  await tx.update(rooms).set(set).where(eq(rooms.id, id));
}

/** Move the lifecycle state and replace `metadata` in one UPDATE. See `writeRoomTypeLifecycle`. */
export async function writeRoomLifecycle(
  tx: TenantTx,
  id: RoomId,
  isActive: boolean | null,
  metadata: Record<string, unknown>,
): Promise<void> {
  const set: Record<string, unknown> = { metadata, updatedAt: sql`now()` };
  if (isActive !== null) {
    set.isActive = isActive;
    set.deactivatedAt = isActive ? null : sql`now()`;
  }
  await tx.update(rooms).set(set).where(eq(rooms.id, id));
}

/** How many active rooms a type has. A type with any cannot be deactivated. */
export async function countActiveRoomsOfType(
  tx: TenantTx,
  roomTypeId: RoomTypeId,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(rooms)
    .where(and(eq(rooms.roomTypeId, roomTypeId), eq(rooms.isActive, true)));
  return rows[0]?.n ?? 0;
}

export function isRoomNumberUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'rooms_unit_number_unique';
}

export type RoomListFilters = { roomTypeId?: RoomTypeId; includeInactive?: boolean };
export type RoomCursor = { number: string; id: RoomId };
export type RoomPage = { rooms: readonly Room[]; nextCursor: RoomCursor | null };

/**
 * The rooms of one business unit, forward-paginated per ADR 0014 and
 * ordered by `(number, id)` as text. Inactive rooms are left out unless
 * `includeInactive` is set.
 */
export async function listRooms(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  filters: RoomListFilters,
  cursor: RoomCursor | null,
  limit: number,
): Promise<RoomPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listRooms: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }
  const conditions: SQL[] = [eq(rooms.businessUnitId, businessUnitId)];
  if (filters.roomTypeId !== undefined) conditions.push(eq(rooms.roomTypeId, filters.roomTypeId));
  if (!filters.includeInactive) conditions.push(eq(rooms.isActive, true));
  if (cursor !== null) {
    conditions.push(sql`(${rooms.number}, ${rooms.id}) > (${cursor.number}, ${cursor.id})`);
  }
  const rows = await tx
    .select()
    .from(rooms)
    .where(and(...conditions))
    .orderBy(rooms.number, rooms.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];
  return {
    rooms: pageRows.map(rowToRoom),
    nextCursor: hasMore && lastRow ? { number: lastRow.number, id: lastRow.id } : null,
  };
}

/** Every active room of a business unit, in door-number order. Not paginated. */
export async function listActiveRooms(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<Room[]> {
  const rows = await tx
    .select()
    .from(rooms)
    .where(and(eq(rooms.businessUnitId, businessUnitId), eq(rooms.isActive, true)))
    .orderBy(...byNumber);
  return rows.map(rowToRoom);
}

/** Every room of a business unit, in use or not, in door-number order. Not paginated. */
export async function listRoomsOfUnit(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<Room[]> {
  const rows = await tx
    .select()
    .from(rooms)
    .where(eq(rooms.businessUnitId, businessUnitId))
    .orderBy(...byNumber);
  return rows.map(rowToRoom);
}

/** Every business unit of the tenant that has a room, active or not. */
export async function listUnitsWithRooms(tx: TenantTx): Promise<BusinessUnitId[]> {
  const rows = await tx.selectDistinct({ id: rooms.businessUnitId }).from(rooms);
  return rows.map((row) => row.id);
}

/**
 * Set how clean a room is. **The caller holds the venue's booking
 * lock**: whether a guest can go into a room is decided from this.
 *
 * **A caller that makes a room dirty, or clean by hand, also keeps the
 * room's housekeeping task in step** (`roomNeedsCleaning`,
 * `roomCleanedByHand` in services/housekeeping-steps.ts): a room is
 * dirty exactly when it has a task that is still to do.
 */
export async function writeRoomHousekeepingStatus(
  tx: TenantTx,
  id: RoomId,
  status: RoomHousekeepingStatus,
): Promise<void> {
  await tx
    .update(rooms)
    .set({ housekeepingStatus: status, updatedAt: sql`now()` })
    .where(eq(rooms.id, id));
}

/**
 * Take a room out of order, or with `null` put it back in service; a
 * room that returns is `dirty`. **The caller holds the venue's booking
 * lock.**
 */
export async function writeRoomOutOfOrder(
  tx: TenantTx,
  id: RoomId,
  outOfOrder: RoomOutOfOrder | null,
): Promise<void> {
  await tx
    .update(rooms)
    .set(
      outOfOrder === null
        ? {
            outOfOrderSince: null,
            outOfOrderReason: null,
            outOfOrderBy: null,
            housekeepingStatus: 'dirty',
            updatedAt: sql`now()`,
          }
        : {
            outOfOrderSince: outOfOrder.since,
            outOfOrderReason: outOfOrder.reason,
            outOfOrderBy: outOfOrder.by,
            updatedAt: sql`now()`,
          },
    )
    .where(eq(rooms.id, id));
}

/**
 * The rooms of a type that are free for a stay, in door-number order
 * (docs/modules/accommodation.md, "Which room is free"): active, not
 * out of order, and held by no reservation for any night from
 * `arrival` up to, not including, `departure`.
 *
 * One more case, which dates alone would miss: **a room whose guest is
 * still in it is not free for a stay that begins today or earlier**,
 * whatever that guest's departure date says. `today` is the venue's
 * calendar date. `blocksStay` in the domain is the same rule for a
 * plan worked out in memory; keep them alike.
 *
 * `except` leaves one reservation out of the count: the one being
 * moved, whose own room is free as far as it is concerned.
 *
 * **Meaningful only under the venue's booking lock** (`lockBooking`):
 * without it a room found free here can be taken before the caller has
 * written. The exclusion constraint would then refuse the caller.
 */
export async function findFreeRooms(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  roomTypeId: RoomTypeId,
  stay: { arrival: Date; departure: Date },
  today: Date,
  except?: RoomReservationId,
): Promise<Room[]> {
  const beginsByToday = stay.arrival.getTime() <= today.getTime();
  const holdsANight = tx
    .select({ one: sql`1` })
    .from(roomReservations)
    .where(
      and(
        eq(roomReservations.roomId, rooms.id),
        inArray(roomReservations.status, [...HOLDING_STATUSES]),
        // Two stays share a night when each begins before the other ends.
        lt(roomReservations.arrival, stay.departure),
        or(
          gt(roomReservations.departure, stay.arrival),
          // The guest who has overstayed: theirs through tonight.
          ...(beginsByToday ? [eq(roomReservations.status, 'in-house')] : []),
        ),
        ...(except === undefined ? [] : [ne(roomReservations.id, except)]),
      ),
    );
  const rows = await tx
    .select()
    .from(rooms)
    .where(
      and(
        eq(rooms.businessUnitId, businessUnitId),
        eq(rooms.roomTypeId, roomTypeId),
        eq(rooms.isActive, true),
        isNull(rooms.outOfOrderSince),
        notExists(holdsANight),
      ),
    )
    .orderBy(...byNumber);
  return rows.map(rowToRoom);
}
