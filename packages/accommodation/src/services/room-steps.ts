import type { BusinessUnitId, RoomId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import {
  type Room,
  type RoomHousekeepingStatus,
  isRoomReady,
  roomStatusOf,
} from '../domain/room.js';
import { findGuestInRoom } from '../infrastructure/repositories/reservation-repository.js';

/**
 * Why a guest cannot go into a room now. Each carries the room's number
 * so that a screen can say which room without asking again.
 *
 *   - `RoomOutOfOrder`: it cannot be let until it returns to service.
 *   - `RoomOccupied`: another guest is in it, possibly one who has
 *     stayed past the departure date.
 *   - `RoomNotReady`: it has not been cleaned.
 */
export type RoomNotReadyError =
  | { kind: 'RoomOutOfOrder'; id: RoomId; number: string }
  | { kind: 'RoomOccupied'; id: RoomId; number: string }
  | {
      kind: 'RoomNotReady';
      id: RoomId;
      number: string;
      housekeepingStatus: RoomHousekeepingStatus;
    };

/**
 * Can a guest go into this room now (docs/modules/accommodation.md,
 * "The state of a room")? `null` when it is ready.
 *
 * **Only under the venue's booking lock**: everything that changes the
 * answer takes it.
 */
export async function whyRoomIsNotReady(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  room: Room,
): Promise<RoomNotReadyError | null> {
  const guest = await findGuestInRoom(tx, businessUnitId, room.id);
  const status = roomStatusOf(room, guest !== null);
  if (isRoomReady(status)) return null;
  const { id, number } = room;
  if (status === 'out-of-order') return { kind: 'RoomOutOfOrder', id, number };
  if (status === 'occupied') return { kind: 'RoomOccupied', id, number };
  return { kind: 'RoomNotReady', id, number, housekeepingStatus: room.housekeepingStatus };
}
