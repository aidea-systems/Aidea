import { type Reservation, isExpected } from './reservation.js';
import type { RoomType } from './room-type.js';
import { type Room, type RoomStatus, roomStatusOf } from './room.js';

/** A room as the reception sees it: its status, who is in it, and who is due into it next. */
export type RoomBoardEntry = {
  readonly room: Room;
  readonly roomTypeName: string;
  /** Worked out, not stored: see `roomStatusOf`. */
  readonly status: RoomStatus;
  /** The reservation whose guest is in the room now. */
  readonly guest: Reservation | null;
  /**
   * The next reservation that is due into the room: the earliest of
   * those that hold it and whose guest has not come. Its arrival may be
   * today, later, or already past for a guest who is late.
   */
  readonly next: Reservation | null;
};

/**
 * The rooms of a venue with what holds each (docs/modules/
 * accommodation.md, "What can be read"). Pure.
 *
 * `holds` are the reservations that hold a room now or later
 * (`listHoldsFrom`), in any order. A room has at most one guest in it,
 * which the database guarantees. Rooms come back in the order given.
 */
export function buildRoomBoard(
  rooms: readonly Room[],
  roomTypes: readonly Pick<RoomType, 'id' | 'name'>[],
  holds: readonly Reservation[],
): RoomBoardEntry[] {
  const typeName = new Map(roomTypes.map((type) => [type.id, type.name]));
  return rooms.map((room) => {
    const ofRoom = holds.filter((r) => r.roomId === room.id);
    const guest = ofRoom.find((r) => r.status === 'in-house') ?? null;
    const next =
      ofRoom
        .filter((r) => isExpected(r.status))
        .sort((a, b) => a.arrival.getTime() - b.arrival.getTime() || a.number - b.number)[0] ??
      null;
    const name = typeName.get(room.roomTypeId);
    if (name === undefined) {
      // rooms_type_in_business_unit_fk says it exists.
      throw new Error(`buildRoomBoard: the type of room ${room.id} is missing`);
    }
    return { room, roomTypeName: name, status: roomStatusOf(room, guest !== null), guest, next };
  });
}
