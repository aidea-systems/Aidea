import type { RoomId, RoomReservationId, RoomTypeId } from '@bi/core';
import { describe, expect, it } from 'vitest';
import type { Reservation } from './reservation.js';
import { buildRoomBoard } from './room-board.js';
import { planRoomEvacuation } from './room-moves.js';
import { type Room, isRoomReady, parseRoomHousekeepingStatus, roomStatusOf } from './room.js';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const TYPE = 'type-double' as RoomTypeId;

/** A room in service; only what the rules under test read is real. */
function room(number: string, overrides: Partial<Room> = {}): Room {
  return {
    id: `room-${number}` as RoomId,
    roomTypeId: TYPE,
    number,
    housekeepingStatus: 'clean',
    outOfOrder: null,
    isActive: true,
    ...overrides,
  } as Room;
}

let nextNumber = 1;
/** A reservation of a room for some nights. */
function hold(
  roomNumber: string,
  arrival: string,
  departure: string,
  status: Reservation['status'] = 'confirmed',
): Reservation {
  const number = nextNumber++;
  return {
    id: `reservation-${number}` as RoomReservationId,
    number,
    roomId: `room-${roomNumber}` as RoomId,
    arrival: day(arrival),
    departure: day(departure),
    status,
  } as Reservation;
}

const outOfOrder = { since: new Date('2026-12-09T08:00:00Z'), reason: 'Leak', by: 'someone' };

describe('the status a room shows', () => {
  it('is out of order before anything else, then occupied, then how clean it is', () => {
    expect(roomStatusOf(room('101'), false)).toBe('clean');
    expect(roomStatusOf(room('101', { housekeepingStatus: 'dirty' }), false)).toBe('dirty');
    expect(roomStatusOf(room('101', { housekeepingStatus: 'inspected' }), false)).toBe('inspected');
    // A guest in the room hides how clean it is.
    expect(roomStatusOf(room('101', { housekeepingStatus: 'dirty' }), true)).toBe('occupied');
    expect(roomStatusOf(room('101', { outOfOrder }), false)).toBe('out-of-order');
    expect(roomStatusOf(room('101', { outOfOrder }), true)).toBe('out-of-order');
  });

  it('is ready for a guest only when clean or inspected', () => {
    expect(isRoomReady('clean')).toBe(true);
    expect(isRoomReady('inspected')).toBe(true);
    expect(isRoomReady('dirty')).toBe(false);
    expect(isRoomReady('occupied')).toBe(false);
    expect(isRoomReady('out-of-order')).toBe(false);
  });

  it('parses the three cleaning states and throws on anything else', () => {
    expect(parseRoomHousekeepingStatus('inspected')).toBe('inspected');
    expect(() => parseRoomHousekeepingStatus('occupied')).toThrow(/unknown housekeeping status/);
  });
});

describe('the rooms as the reception sees them', () => {
  it('shows the guest in each room and the earliest reservation still due into it', () => {
    const types = [{ id: TYPE, name: 'Double' }];
    const inHouse = hold('101', '2026-12-08', '2026-12-10', 'in-house');
    const late = hold('102', '2026-12-09', '2026-12-11', 'booked');
    const later = hold('102', '2026-12-11', '2026-12-12');
    const afterTheGuest = hold('101', '2026-12-10', '2026-12-11');

    const board = buildRoomBoard(
      [room('101', { housekeepingStatus: 'dirty' }), room('102'), room('103', { outOfOrder })],
      types,
      [later, afterTheGuest, inHouse, late],
    );
    expect(
      board.map((e) => [e.room.number, e.status, e.guest?.id ?? null, e.next?.id ?? null]),
    ).toEqual([
      ['101', 'occupied', inHouse.id, afterTheGuest.id],
      // A guest who is late is still the next one due.
      ['102', 'clean', null, late.id],
      ['103', 'out-of-order', null, null],
    ]);
    expect(board[0]?.roomTypeName).toBe('Double');
  });

  it('throws when a room’s type is not among the types given', () => {
    expect(() => buildRoomBoard([room('101')], [], [])).toThrow(/type of room/);
  });
});

describe('emptying a room that goes out of order', () => {
  const today = day('2026-12-10');
  const rooms = [room('101'), room('102'), room('103')];

  it('gives each reservation the first room free for its nights, earliest arrival first', () => {
    const second = hold('101', '2026-12-15', '2026-12-16');
    const first = hold('101', '2026-12-12', '2026-12-14');
    const elsewhere = hold('102', '2026-12-12', '2026-12-13');

    const plan = planRoomEvacuation({
      roomId: room('101').id,
      rooms,
      holds: [second, first, elsewhere],
      today,
    });
    expect(plan.stuck).toEqual([]);
    expect(plan.moves.map((m) => [m.reservation.id, m.toRoom.number])).toEqual([
      // 102 is held on the 12th, so the first goes to 103.
      [first.id, '103'],
      [second.id, '102'],
    ]);
  });

  it('counts a room given to one reservation as held for the next', () => {
    const a = hold('101', '2026-12-12', '2026-12-14');
    const b = hold('101', '2026-12-14', '2026-12-15');
    const c = hold('101', '2026-12-14', '2026-12-16');
    // c is not real data (b and c share a night in one room); it stands for "two that cannot share".
    const plan = planRoomEvacuation({
      roomId: room('101').id,
      rooms: [room('101'), room('102')],
      holds: [a, b, c],
      today,
    });
    expect(plan.moves.map((m) => m.reservation.id)).toEqual([a.id, b.id]);
    expect(plan.stuck.map((r) => r.id)).toEqual([c.id]);
  });

  it('puts nobody into a room that is inactive, out of order, or has a guest who has not left', () => {
    const toMove = hold('101', '2026-12-10', '2026-12-11');
    const overstayer = hold('104', '2026-12-08', '2026-12-10', 'in-house');
    const plan = planRoomEvacuation({
      roomId: room('101').id,
      rooms: [
        room('101'),
        room('102', { isActive: false }),
        room('103', { outOfOrder }),
        room('104'),
      ],
      holds: [toMove, overstayer],
      today,
    });
    expect(plan.moves).toEqual([]);
    expect(plan.stuck.map((r) => r.id)).toEqual([toMove.id]);
  });

  it('leaves alone what does not hold the room: other rooms, and stays that are over', () => {
    const gone = hold('101', '2026-12-08', '2026-12-10', 'checked-out');
    const other = hold('102', '2026-12-12', '2026-12-13');
    const plan = planRoomEvacuation({
      roomId: room('101').id,
      rooms,
      holds: [gone, other],
      today,
    });
    expect(plan).toEqual({ moves: [], stuck: [] });
  });
});
