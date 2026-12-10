import type { BusinessUnitId, RoomId, RoomTypeId } from '@bi/core';
import { ROOM_HOUSEKEEPING_STATUSES, type rooms } from '../infrastructure/db/tables/rooms.js';

export { ROOM_HOUSEKEEPING_STATUSES };
/** How clean a room is. `inspected` is a clean room that was checked. */
export type RoomHousekeepingStatus = (typeof ROOM_HOUSEKEEPING_STATUSES)[number];

/** Closed-enum parser. Throws on a value the DB CHECK should have refused. */
export function parseRoomHousekeepingStatus(raw: string): RoomHousekeepingStatus {
  const found = ROOM_HOUSEKEEPING_STATUSES.find((s) => s === raw);
  if (found === undefined) {
    throw new Error(`parseRoomHousekeepingStatus: unknown housekeeping status "${raw}"`);
  }
  return found;
}

/**
 * Longest reason for a room being out of order. Paired with the DB
 * CHECK `rooms_out_of_order_consistency_check` in migration 0001.
 */
export const ROOM_OUT_OF_ORDER_REASON_MAX_LENGTH = 200;

/** Why a room cannot be let, since when, and who said so (a user id or `SYSTEM_ACTOR_ID`). */
export type RoomOutOfOrder = {
  readonly since: Date;
  readonly reason: string;
  readonly by: string;
};

/**
 * The one status a screen shows for a room, in the frontend's own
 * strings. **It is worked out, never stored** (ADR 0024, "Arrivals and
 * departures"): `occupied` is "a reservation of this room is in-house",
 * and the room's row does not hold a copy of that.
 */
export const ROOM_STATUSES = ['occupied', 'inspected', 'clean', 'dirty', 'out-of-order'] as const;
export type RoomStatus = (typeof ROOM_STATUSES)[number];

/** Out of order if it is, otherwise occupied if a guest is in it, otherwise how clean it is. */
export function roomStatusOf(
  room: Pick<Room, 'outOfOrder' | 'housekeepingStatus'>,
  occupied: boolean,
): RoomStatus {
  if (room.outOfOrder !== null) return 'out-of-order';
  if (occupied) return 'occupied';
  return room.housekeepingStatus;
}

/** Can a guest go into it now? Clean or inspected, with nobody in it and nothing wrong with it. */
export const isRoomReady = (status: RoomStatus): boolean =>
  status === 'clean' || status === 'inspected';

/**
 * Longest allowed room number. Paired with the DB CHECK
 * `rooms_number_check` in migration 0000 (ADR 0012).
 */
export const ROOM_NUMBER_MAX_LENGTH = 10;

/** The floors a room may be on. Paired with the DB CHECK `rooms_floor_check` in migration 0000. */
export const ROOM_FLOOR_MIN = -5;
export const ROOM_FLOOR_MAX = 200;

/**
 * Domain shape of a Room row: one room a guest can be put in. See
 * docs/modules/accommodation.md.
 *
 * `businessUnitId` and `roomTypeId` are create-only: reservations are
 * for a type and hold a room of it.
 *
 * `housekeepingStatus` and `outOfOrder` are the state of the room, and
 * are changed only by the operations of `services/room-state.ts` and by
 * a check-out. They are not among the updatable fields.
 */
export type Room = {
  readonly id: RoomId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly roomTypeId: RoomTypeId;
  readonly number: string;
  readonly floor: number;
  readonly housekeepingStatus: RoomHousekeepingStatus;
  /** `null` while the room is in service. */
  readonly outOfOrder: RoomOutOfOrder | null;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** The fields `updateRoom` may change (ADR 0013). `metadata` replaces wholesale. */
export type UpdatableRoomFields = {
  number: string;
  floor: number;
  metadata: Record<string, unknown>;
};

function outOfOrderOf(row: typeof rooms.$inferSelect): RoomOutOfOrder | null {
  const { outOfOrderSince: since, outOfOrderReason: reason, outOfOrderBy: by } = row;
  if (since === null && reason === null && by === null) return null;
  if (since === null || reason === null || by === null) {
    // rooms_out_of_order_consistency_check says all three or none.
    throw new Error(`room ${row.id}: its out-of-order columns disagree`);
  }
  return { since, reason, by };
}

export function rowToRoom(row: typeof rooms.$inferSelect): Room {
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    roomTypeId: row.roomTypeId,
    number: row.number,
    floor: row.floor,
    housekeepingStatus: parseRoomHousekeepingStatus(row.housekeepingStatus),
    outOfOrder: outOfOrderOf(row),
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
