import type { Reservation } from './reservation.js';
import type { RoomType } from './room-type.js';
import type { Room } from './room.js';

/** A room as the reception sees it: who holds it tonight, and who holds it next. */
export type RoomBoardEntry = {
  readonly room: Room;
  readonly roomTypeName: string;
  /** The reservation that holds the room for tonight, the night of `today`. */
  readonly tonight: Reservation | null;
  /** The next reservation that will hold it, arriving after today. */
  readonly next: Reservation | null;
};

/**
 * The rooms of a venue with what holds each (docs/modules/
 * accommodation.md, "What can be read"). Pure: today is an argument.
 *
 * `holds` are the reservations that hold a room for a night on or after
 * `today`, in any order. A room has at most one for tonight, which the
 * database guarantees; of those that arrive later the earliest counts.
 * Rooms come back in the order given.
 */
export function buildRoomBoard(
  rooms: readonly Room[],
  roomTypes: readonly RoomType[],
  holds: readonly Reservation[],
  today: Date,
): RoomBoardEntry[] {
  const typeName = new Map(roomTypes.map((type) => [type.id, type.name]));
  const now = today.getTime();
  return rooms.map((room) => {
    const ofRoom = holds.filter((r) => r.roomId === room.id);
    const tonight =
      ofRoom.find((r) => r.arrival.getTime() <= now && r.departure.getTime() > now) ?? null;
    const next =
      ofRoom
        .filter((r) => r.arrival.getTime() > now)
        .sort((a, b) => a.arrival.getTime() - b.arrival.getTime())[0] ?? null;
    const name = typeName.get(room.roomTypeId);
    if (name === undefined) {
      // rooms_type_in_business_unit_fk says it exists.
      throw new Error(`buildRoomBoard: the type of room ${room.id} is missing`);
    }
    return { room, roomTypeName: name, tonight, next };
  });
}
