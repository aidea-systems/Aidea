import type { RoomId } from '@bi/core';
import { type Reservation, blocksStay, isExpected } from './reservation.js';
import type { Room } from './room.js';

/** One reservation and the room it would be moved to. */
export type RoomMove = { readonly reservation: Reservation; readonly toRoom: Room };

/**
 * Where the reservations that hold a room would go if it were taken
 * out of order (docs/modules/accommodation.md, "The state of a room").
 * Pure; nothing is written.
 *
 *   - `roomId`: the room to empty.
 *   - `rooms`: the rooms of its type, in the order to prefer them.
 *     Inactive rooms and rooms out of order take nobody.
 *   - `holds`: every reservation of the venue that holds a room now or
 *     later (`listHoldsFrom`).
 *   - `today`: the venue's calendar date.
 *
 * Each reservation whose guest has not come is given the first room
 * that nothing holds for its nights, earliest arrival first, and a room
 * given to one counts as held for the next. `stuck` are those no room
 * could take. **All or nothing is the caller's rule**: with anything
 * stuck, nothing is moved.
 *
 * It does not try every order of filling the rooms, so it can leave a
 * reservation stuck that a cleverer plan would place. The reception
 * then moves one by hand and asks again.
 */
export function planRoomEvacuation(input: {
  roomId: RoomId;
  rooms: readonly Room[];
  holds: readonly Reservation[];
  today: Date;
}): { moves: RoomMove[]; stuck: Reservation[] } {
  const { roomId, rooms, holds, today } = input;
  const toMove = holds
    .filter((r) => r.roomId === roomId && isExpected(r.status))
    .sort((a, b) => a.arrival.getTime() - b.arrival.getTime() || a.number - b.number);
  const leaving = new Set(toMove.map((r) => r.id));
  // Who holds which room as the plan stands: everyone who stays put, then each one placed.
  const placed: { roomId: RoomId; reservation: Reservation }[] = holds
    .filter((r) => !leaving.has(r.id))
    .map((reservation) => ({ roomId: reservation.roomId, reservation }));
  const candidates = rooms.filter(
    (room) => room.id !== roomId && room.isActive && room.outOfOrder === null,
  );

  const moves: RoomMove[] = [];
  const stuck: Reservation[] = [];
  for (const reservation of toMove) {
    const toRoom = candidates.find(
      (room) =>
        !placed.some(
          (held) => held.roomId === room.id && blocksStay(held.reservation, reservation, today),
        ),
    );
    if (toRoom === undefined) {
      stuck.push(reservation);
      continue;
    }
    moves.push({ reservation, toRoom });
    placed.push({ roomId: toRoom.id, reservation });
  }
  return { moves, stuck };
}
