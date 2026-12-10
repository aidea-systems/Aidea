import type { BusinessUnitId, RoomId, RoomTypeId } from '@bi/core';
import type { rooms } from '../infrastructure/db/tables/rooms.js';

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
 */
export type Room = {
  readonly id: RoomId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly roomTypeId: RoomTypeId;
  readonly number: string;
  readonly floor: number;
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

export function rowToRoom(row: typeof rooms.$inferSelect): Room {
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    roomTypeId: row.roomTypeId,
    number: row.number,
    floor: row.floor,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
