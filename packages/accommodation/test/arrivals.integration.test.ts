import { randomUUID } from 'node:crypto';
import { type RoomId, type RoomReservationId, isOk } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CreateReservationInput,
  type ReservationStatusChange,
  type RoomHousekeepingStatus,
  changeReservationRoom,
  changeReservationStatus,
  checkInGuest,
  checkOutGuest,
  createReservation,
  createRoom,
  deactivateRoom,
  findReservationDetails,
  readFrontDesk,
  readRoom,
  readRoomBoard,
  readRoomChoices,
  returnRoomToService,
  setRoomHousekeepingStatus,
  setRoomOutOfOrder,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  type Hotel,
  type TestClock,
  UNKNOWN_ID,
  accommodationDeps,
  asA,
  day,
  hotel,
  must,
  testClock,
} from './helpers/hotel.js';
import {
  ACC_USER_A,
  cleanupAccommodationTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

/**
 * Arrivals and departures: checking a guest in and out, the state of a
 * room, and the front desk (docs/modules/accommodation.md; ADR 0024,
 * "Arrivals and departures"). Against a real database.
 */

let userDb: Database;
let superuserDb: Database;
let clock: TestClock;
let h: Hotel;

beforeAll(async () => {
  const clients = getTestDbClients();
  userDb = clients.userDb;
  superuserDb = clients.superuserDb;
  await ensureTestTenants(clients.serviceDb);
});

beforeEach(async () => {
  await cleanupAccommodationTestData(superuserDb);
  // Ten in the morning in Zagreb on 10 December 2026.
  clock = testClock('2026-12-10T09:00:00Z');
  h = await hotel(userDb, clock);
});

afterAll(async () => {
  await cleanupAccommodationTestData(superuserDb);
});

const deps = () => accommodationDeps(clock);
const read = <T>(fn: (tx: Parameters<Parameters<typeof withTenantTx>[1]>[0]) => Promise<T>) =>
  asA(() => withTenantTx(userDb, fn));
const at = (iso: string) => {
  clock.now = new Date(iso);
};

/** A reservation for a double from today to the 12th, unless said otherwise. */
async function booked(guestName: string, overrides: Partial<CreateReservationInput> = {}) {
  const made = await asA(() =>
    createReservation(userDb, deps(), {
      businessUnitId: h.hotel,
      clientRequestId: randomUUID(),
      guestName,
      adults: 2,
      roomTypeId: h.double,
      arrival: day('2026-12-10'),
      departure: day('2026-12-12'),
      ratePlanId: h.flexible,
      ...overrides,
    }),
  );
  return must(`reservation for ${guestName}`, made).reservation;
}
const book = (guestName: string, overrides: Partial<CreateReservationInput> = {}) =>
  asA(() =>
    createReservation(userDb, deps(), {
      businessUnitId: h.hotel,
      clientRequestId: randomUUID(),
      guestName,
      adults: 2,
      roomTypeId: h.double,
      arrival: day('2026-12-10'),
      departure: day('2026-12-12'),
      ratePlanId: h.flexible,
      ...overrides,
    }),
  );

const checkIn = (id: RoomReservationId, options: { roomId?: RoomId; note?: string } = {}) =>
  asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id, ...options }));
const checkOut = (id: RoomReservationId, note?: string) =>
  asA(() =>
    checkOutGuest(userDb, deps(), {
      businessUnitId: h.hotel,
      id,
      ...(note === undefined ? {} : { note }),
    }),
  );
const setStatus = (id: RoomReservationId, status: ReservationStatusChange) =>
  asA(() => changeReservationStatus(userDb, deps(), { businessUnitId: h.hotel, id, status }));
const move = (id: RoomReservationId, roomId: RoomId) =>
  asA(() => changeReservationRoom(userDb, deps(), { businessUnitId: h.hotel, id, roomId }));
const clean = (roomId: RoomId, status: RoomHousekeepingStatus = 'clean') =>
  asA(() => setRoomHousekeepingStatus(userDb, deps(), { businessUnitId: h.hotel, roomId, status }));
const outOfOrder = (roomId: RoomId, reason = 'Leak in the bathroom') =>
  asA(() => setRoomOutOfOrder(userDb, deps(), { businessUnitId: h.hotel, roomId, reason }));
const backInService = (roomId: RoomId) =>
  asA(() => returnRoomToService(userDb, deps(), { businessUnitId: h.hotel, roomId }));

const reservation = async (id: RoomReservationId) => {
  const found = await read((tx) => findReservationDetails(tx, h.hotel, id));
  if (found === null) throw new Error(`reservation ${id} is not there`);
  return found;
};
/** What each room shows: `[number, status, guest in it, next due]`. */
const board = async () => {
  const rooms = await read((tx) => readRoomBoard(tx, deps(), h.hotel));
  return (rooms?.rooms ?? []).map((r) => [
    r.room.number,
    r.status,
    r.guest?.guestName ?? null,
    r.next?.guestName ?? null,
  ]);
};
/** An UPDATE as the application's own role, outside the services: what the database itself allows. */
const rawUpdate = (statement: ReturnType<typeof sql>) =>
  asA(() => withTenantTx(userDb, (tx) => tx.execute(statement)));
const constraintOf = async (attempt: Promise<unknown>): Promise<string | null> => {
  try {
    await attempt;
    return null;
  } catch (e: unknown) {
    const name = (e as { constraint_name?: unknown }).constraint_name;
    return typeof name === 'string' ? name : `no constraint: ${String(e)}`;
  }
};

describe('checking a guest in', () => {
  it('puts the guest in the house, in the room held, and says when and who', async () => {
    const ana = await booked('Ana Anić');
    at('2026-12-10T14:30:00Z');
    const done = await checkIn(ana.id, { note: 'Late check-out agreed' });

    expect(isOk(done)).toBe(true);
    if (!isOk(done)) return;
    expect(done.value.roomNumber).toBe('101');
    expect(done.value.reservation).toMatchObject({
      status: 'in-house',
      roomId: h.room101,
      checkedInAt: new Date('2026-12-10T14:30:00Z'),
      checkedOutAt: null,
    });
    expect(done.value.reservation.statusHistory).toEqual([
      { status: 'booked', at: '2026-12-10T09:00:00.000Z', by: ACC_USER_A, note: null },
      {
        status: 'in-house',
        at: '2026-12-10T14:30:00.000Z',
        by: ACC_USER_A,
        note: 'Late check-out agreed',
      },
    ]);
    expect(await board()).toEqual([
      ['101', 'occupied', 'Ana Anić', null],
      ['102', 'clean', null, null],
      ['201', 'clean', null, null],
    ]);

    // Asked again, it is the same guest in the same room, and nothing more is written.
    at('2026-12-10T15:00:00Z');
    const again = await checkIn(ana.id);
    expect(isOk(again) && again.value.reservation.statusHistory).toHaveLength(2);
    expect(isOk(again) && again.value.reservation.checkedInAt).toEqual(
      new Date('2026-12-10T14:30:00Z'),
    );
    // Naming another room for a guest who is in is a move, not a check-in.
    expect(await checkIn(ana.id, { roomId: h.room102 })).toEqual({
      kind: 'err',
      error: { kind: 'StatusChangeNotAllowed', id: ana.id, status: 'in-house' },
    });
  });

  it('waits for the arrival date, takes a late guest, and stops when no night is left', async () => {
    const early = await booked('Rano', {
      arrival: day('2026-12-11'),
      departure: day('2026-12-13'),
    });
    expect(await checkIn(early.id)).toEqual({
      kind: 'err',
      error: {
        kind: 'TooEarlyForCheckIn',
        id: early.id,
        arrival: day('2026-12-11'),
        today: day('2026-12-10'),
      },
    });

    const never = await booked('Nikad', { roomId: h.room102 });

    // Half past midnight in Zagreb on the 12th: the venue's date decides, not UTC's.
    at('2026-12-11T23:30:00Z');
    const late = await checkIn(early.id);
    expect(isOk(late) && late.value.reservation.status).toBe('in-house');

    at('2026-12-12T09:00:00Z');
    expect(await checkIn(never.id)).toEqual({
      kind: 'err',
      error: {
        kind: 'StayHasEnded',
        id: never.id,
        departure: day('2026-12-12'),
        today: day('2026-12-12'),
      },
    });
  });

  it('refuses a reservation that is over, and one that is not there', async () => {
    const gone = await booked('Otkazano');
    await setStatus(gone.id, 'cancelled');
    expect(await checkIn(gone.id)).toEqual({
      kind: 'err',
      error: { kind: 'StatusChangeNotAllowed', id: gone.id, status: 'cancelled' },
    });
    const unknown = UNKNOWN_ID as RoomReservationId;
    expect(await checkIn(unknown)).toEqual({
      kind: 'err',
      error: { kind: 'ReservationNotFound', id: unknown },
    });
  });

  it('needs a room that is ready, and can take another ready room of the type', async () => {
    const ana = await booked('Ana Anić');
    await clean(h.room101, 'dirty');
    expect(await checkIn(ana.id)).toEqual({
      kind: 'err',
      error: { kind: 'RoomNotReady', id: h.room101, number: '101', housekeepingStatus: 'dirty' },
    });
    expect((await reservation(ana.id)).reservation.status).toBe('booked');

    // The desk offers what is ready, with the held room first and what is wrong with it.
    const choices = must(
      'choices',
      await read((tx) => readRoomChoices(tx, deps(), h.hotel, ana.id)),
    );
    expect(choices.map((c) => [c.room.number, c.held, c.status, c.ready])).toEqual([
      ['101', true, 'dirty', false],
      ['102', false, 'clean', true],
    ]);

    const moved = await checkIn(ana.id, { roomId: h.room102 });
    expect(isOk(moved) && moved.value.roomNumber).toBe('102');
    // The hold went with the guest: 101 is free for the same nights.
    const next = await book('Sljedeći', { roomId: h.room101 });
    expect(isOk(next)).toBe(true);
    expect(await board()).toEqual([
      ['101', 'dirty', null, 'Sljedeći'],
      ['102', 'occupied', 'Ana Anić', null],
      ['201', 'clean', null, null],
    ]);
  });

  it('refuses a named room that is of another type, unknown, held, or out of order', async () => {
    const ana = await booked('Ana Anić');
    const other = await booked('Drugi', { roomId: h.room102 });
    const refusal = async (roomId: RoomId) => {
      const result = await checkIn(ana.id, { roomId });
      return isOk(result) ? 'ok' : result.error.kind;
    };

    expect(await refusal(h.room201)).toBe('RoomNotOfType');
    expect(await refusal(UNKNOWN_ID as RoomId)).toBe('RoomNotFound');
    // Clean and empty, but another guest's for these nights.
    expect(await refusal(h.room102)).toBe('RoomNotFree');

    await setStatus(other.id, 'cancelled');
    must('out of order', await outOfOrder(h.room102));
    expect(await checkIn(ana.id, { roomId: h.room102 })).toEqual({
      kind: 'err',
      error: { kind: 'RoomOutOfOrder', id: h.room102, number: '102' },
    });
    expect((await reservation(ana.id)).reservation).toMatchObject({
      status: 'booked',
      roomId: h.room101,
    });
  });

  it('leaves a guest in the house alone: no cancelling, no no-show, no confirming', async () => {
    const ana = await booked('Ana Anić');
    must('check-in', await checkIn(ana.id));
    for (const status of ['cancelled', 'no-show', 'confirmed'] as const) {
      expect(await setStatus(ana.id, status)).toEqual({
        kind: 'err',
        error: { kind: 'StatusChangeNotAllowed', id: ana.id, status: 'in-house' },
      });
    }
  });
});

describe('checking a guest out', () => {
  it('closes the stay and leaves the room dirty', async () => {
    const ana = await booked('Ana Anić');
    must('check-in', await checkIn(ana.id));
    at('2026-12-12T08:15:00Z');
    const done = await checkOut(ana.id, 'Left a suitcase to collect at noon');

    expect(isOk(done)).toBe(true);
    if (!isOk(done)) return;
    expect(done.value.reservation).toMatchObject({
      status: 'checked-out',
      roomId: h.room101,
      checkedInAt: new Date('2026-12-10T09:00:00Z'),
      checkedOutAt: new Date('2026-12-12T08:15:00Z'),
    });
    expect(done.value.reservation.statusHistory.at(-1)).toEqual({
      status: 'checked-out',
      at: '2026-12-12T08:15:00.000Z',
      by: ACC_USER_A,
      note: 'Left a suitcase to collect at noon',
    });
    expect((await board())[0]).toEqual(['101', 'dirty', null, null]);

    // Asked again, nothing changes; and nothing brings the guest back.
    const again = await checkOut(ana.id);
    expect(isOk(again) && again.value.reservation.statusHistory).toHaveLength(3);
    expect(await checkIn(ana.id)).toEqual({
      kind: 'err',
      error: { kind: 'StatusChangeNotAllowed', id: ana.id, status: 'checked-out' },
    });
  });

  it('is only for a guest in the house', async () => {
    const ana = await booked('Ana Anić');
    expect(await checkOut(ana.id)).toEqual({
      kind: 'err',
      error: { kind: 'StatusChangeNotAllowed', id: ana.id, status: 'booked' },
    });
    expect((await board())[0]).toEqual(['101', 'clean', null, 'Ana Anić']);
  });

  it('frees the room from that moment when the guest leaves early', async () => {
    const ana = await booked('Ana Anić', { departure: day('2026-12-14') });
    must('check-in', await checkIn(ana.id));
    at('2026-12-11T09:00:00Z');
    expect(isOk(await book('Prerano', { roomId: h.room101, arrival: day('2026-12-11') }))).toBe(
      false,
    );
    must('check-out', await checkOut(ana.id));
    const next = await book('Sljedeći', {
      roomId: h.room101,
      arrival: day('2026-12-11'),
      departure: day('2026-12-13'),
    });
    expect(isOk(next)).toBe(true);
  });

  it('never records a guest leaving before they came, whatever the clock says', async () => {
    const ana = await booked('Ana Anić');
    at('2026-12-10T14:00:00Z');
    must('check-in', await checkIn(ana.id));
    // Another server, whose clock is a minute behind.
    at('2026-12-10T13:59:00Z');
    const done = must('check-out', await checkOut(ana.id));
    expect(done.reservation.checkedOutAt).toEqual(new Date('2026-12-10T14:00:00Z'));
  });
});

describe('a guest who stays past the departure date', () => {
  it('keeps the room: nobody is booked or checked into it until they leave', async () => {
    const stays = await booked('Ostaje', { departure: day('2026-12-11') });
    const next = await booked('Sljedeći', {
      roomId: h.room101,
      arrival: day('2026-12-11'),
      departure: day('2026-12-12'),
    });
    must('check-in', await checkIn(stays.id));

    at('2026-12-11T12:00:00Z');
    // By the dates alone 101 is the next guest's from today. The guest is still in it.
    expect(await checkIn(next.id)).toEqual({
      kind: 'err',
      error: { kind: 'RoomOccupied', id: h.room101, number: '101' },
    });
    // The database says the same to anything that goes around the services.
    expect(
      await constraintOf(
        rawUpdate(
          sql`update app.room_reservations set status = 'in-house', checked_in_at = now() where id = ${next.id}`,
        ),
      ),
    ).toBe('room_reservations_one_guest_per_room');

    // The next guest is given the other double, and nobody new is put into 101 for tonight.
    const moved = await checkIn(next.id, { roomId: h.room102 });
    expect(isOk(moved) && moved.value.roomNumber).toBe('102');
    expect(
      await book('Bez sobe', { arrival: day('2026-12-11'), departure: day('2026-12-12') }),
    ).toEqual({
      kind: 'err',
      error: { kind: 'NoRoomFree', roomTypeId: h.double },
    });
    // From tomorrow it can be sold: they are expected to have left.
    expect(
      isOk(
        await book('Sutra', {
          roomId: h.room101,
          arrival: day('2026-12-12'),
          departure: day('2026-12-13'),
        }),
      ),
    ).toBe(true);

    // The front desk still shows them as due out, and the room cannot be taken out of use.
    const desk = await read((tx) => readFrontDesk(tx, deps(), h.hotel));
    expect(desk?.departures.map((d) => d.reservation.guestName)).toEqual(['Ostaje']);
    const closing = await asA(() => deactivateRoom(userDb, deps(), h.hotel, h.room101));
    expect(isOk(closing) ? 'ok' : closing.error.kind).toBe('RoomIsHeld');
  });
});

describe('moving a guest who is in the house', () => {
  it('needs a ready room, and leaves the old one to be cleaned', async () => {
    const ana = await booked('Ana Anić');
    must('check-in', await checkIn(ana.id));

    await clean(h.room102, 'dirty');
    expect(await move(ana.id, h.room102)).toEqual({
      kind: 'err',
      error: { kind: 'RoomNotReady', id: h.room102, number: '102', housekeepingStatus: 'dirty' },
    });

    await clean(h.room102);
    const moved = await move(ana.id, h.room102);
    expect(isOk(moved) && moved.value.roomNumber).toBe('102');
    expect(await board()).toEqual([
      ['101', 'dirty', null, null],
      ['102', 'occupied', 'Ana Anić', null],
      ['201', 'clean', null, null],
    ]);
  });

  it('moves a reservation that is only held into a dirty room, but not into one out of order', async () => {
    const ana = await booked('Ana Anić', {
      arrival: day('2026-12-12'),
      departure: day('2026-12-13'),
    });
    await clean(h.room102, 'dirty');
    expect(isOk(await move(ana.id, h.room102))).toBe(true);

    must('out of order', await outOfOrder(h.room101));
    expect(await move(ana.id, h.room101)).toEqual({
      kind: 'err',
      error: { kind: 'RoomOutOfOrder', id: h.room101, number: '101' },
    });
  });
});

describe('the state of a room', () => {
  it('is marked clean by hand, and the same state twice changes nothing', async () => {
    const dirty = must('dirty', await clean(h.room101, 'dirty'));
    expect(dirty).toMatchObject({ status: 'dirty', room: { housekeepingStatus: 'dirty' } });
    const before = dirty.room.updatedAt;

    const again = must('dirty again', await clean(h.room101, 'dirty'));
    expect(again.room.updatedAt).toEqual(before);

    expect(must('clean', await clean(h.room101))).toMatchObject({ status: 'clean' });
    expect(must('inspected', await clean(h.room101, 'inspected'))).toMatchObject({
      status: 'inspected',
    });
    expect(await clean(UNKNOWN_ID as RoomId)).toEqual({
      kind: 'err',
      error: { kind: 'RoomNotFound', id: UNKNOWN_ID },
    });
  });

  it('goes out of order with a reason, takes nobody, and comes back dirty', async () => {
    at('2026-12-10T10:00:00Z');
    const done = must('out of order', await outOfOrder(h.room101, 'Leak in the bathroom'));
    expect(done.moved).toEqual([]);
    expect(done.room).toMatchObject({
      status: 'out-of-order',
      room: {
        outOfOrder: {
          since: new Date('2026-12-10T10:00:00Z'),
          reason: 'Leak in the bathroom',
          by: ACC_USER_A,
        },
      },
    });

    // Asked again with another reason, it is as it was.
    const again = must('again', await outOfOrder(h.room101, 'Something else'));
    expect(again.room.room.outOfOrder?.reason).toBe('Leak in the bathroom');

    // It is not a room a reservation can get, asked for or not; and it has no cleaning state to set.
    expect(await book('Želi 101', { roomId: h.room101 })).toEqual({
      kind: 'err',
      error: { kind: 'RoomNotFree', id: h.room101 },
    });
    expect((await booked('Bilo koja')).roomId).toBe(h.room102);
    expect(await book('Nema više')).toEqual({
      kind: 'err',
      error: { kind: 'NoRoomFree', roomTypeId: h.double },
    });
    expect(await clean(h.room101)).toEqual({
      kind: 'err',
      error: { kind: 'RoomOutOfOrder', id: h.room101, number: '101' },
    });

    const back = must('back', await backInService(h.room101));
    expect(back).toMatchObject({ status: 'dirty', room: { outOfOrder: null } });
    // In service already: nothing changes, and a clean room is not made dirty by asking twice.
    await clean(h.room101);
    expect(must('back again', await backInService(h.room101)).status).toBe('clean');
  });

  it('moves every reservation that holds the room to another room of the type', async () => {
    const first = await booked('Prvi', {
      arrival: day('2026-12-12'),
      departure: day('2026-12-14'),
    });
    const second = await booked('Drugi', {
      roomId: h.room101,
      arrival: day('2026-12-15'),
      departure: day('2026-12-16'),
    });
    const family = await booked('Obitelj', { roomTypeId: h.family });

    const done = must('out of order', await outOfOrder(h.room101));
    expect(done.moved).toEqual([
      { id: first.id, number: first.number, toRoomNumber: '102' },
      { id: second.id, number: second.number, toRoomNumber: '102' },
    ]);
    expect((await reservation(first.id)).roomNumber).toBe('102');
    expect((await reservation(second.id)).roomNumber).toBe('102');
    // Another type's reservation is nobody's business here.
    expect((await reservation(family.id)).roomNumber).toBe('201');
  });

  it('stays in service when one reservation cannot be moved, and moves none', async () => {
    const stuck = await booked('Zapeo', {
      arrival: day('2026-12-12'),
      departure: day('2026-12-14'),
    });
    await booked('U 102', {
      roomId: h.room102,
      arrival: day('2026-12-12'),
      departure: day('2026-12-14'),
    });
    const couldMove = await booked('Mogao bi', {
      roomId: h.room101,
      arrival: day('2026-12-15'),
      departure: day('2026-12-16'),
    });

    expect(await outOfOrder(h.room101)).toEqual({
      kind: 'err',
      error: {
        kind: 'RoomHoldsCannotMove',
        id: h.room101,
        number: '101',
        // Which reservation, and nothing about whose it is.
        reservations: [
          {
            id: stuck.id,
            number: stuck.number,
            arrival: day('2026-12-12'),
            departure: day('2026-12-14'),
          },
        ],
      },
    });
    expect((await reservation(couldMove.id)).roomNumber).toBe('101');
    expect((await board())[0]).toEqual(['101', 'clean', null, 'Zapeo']);
  });

  it('does not go out of order with a guest in it', async () => {
    const ana = await booked('Ana Anić');
    must('check-in', await checkIn(ana.id));
    expect(await outOfOrder(h.room101)).toEqual({
      kind: 'err',
      error: { kind: 'RoomOccupied', id: h.room101, number: '101' },
    });
  });
});

describe('the front desk', () => {
  it('lists who is due, who is in and who is due out, by the venue’s own day', async () => {
    // The 8th: one guest arrives for two nights and is checked in.
    at('2026-12-08T10:00:00Z');
    const leavesToday = await booked('Odlazi danas', {
      arrival: day('2026-12-08'),
      departure: day('2026-12-10'),
    });
    must('check-in', await checkIn(leavesToday.id));

    // The 9th: one guest for a night, in 102; and a family that does not turn up.
    at('2026-12-09T10:00:00Z');
    const oneNight = await booked('Jedna noć', {
      arrival: day('2026-12-09'),
      departure: day('2026-12-10'),
    });
    must('check-in', await checkIn(oneNight.id));
    await booked('Kasni', {
      roomTypeId: h.family,
      arrival: day('2026-12-09'),
      departure: day('2026-12-11'),
    });
    await booked('Stiže danas', { arrival: day('2026-12-10'), departure: day('2026-12-12') });
    const earlyBird = await booked('Rana ptica', {
      arrival: day('2026-12-10'),
      departure: day('2026-12-11'),
    });
    await booked('Tek sutra', {
      roomTypeId: h.family,
      arrival: day('2026-12-11'),
      departure: day('2026-12-12'),
    });

    // The 10th in Zagreb. The one-night guest leaves at eight; the room is cleaned; and
    // the early bird, who came at half past midnight, is counted on the 10th though
    // it was still the 9th in UTC.
    at('2026-12-09T23:10:00Z');
    must('check-out', await checkOut(oneNight.id));
    must('clean', await clean(h.room102));
    at('2026-12-09T23:30:00Z');
    must('check-in', await checkIn(earlyBird.id));

    at('2026-12-10T09:00:00Z');
    const desk = await read((tx) => readFrontDesk(tx, deps(), h.hotel));
    if (desk === null) throw new Error('no front desk');
    const names = (list: typeof desk.arrivals) => list.map((e) => e.reservation.guestName);

    expect(desk.today).toEqual(day('2026-12-10'));
    // The late family first: it was due yesterday.
    expect(names(desk.arrivals)).toEqual(['Kasni', 'Stiže danas']);
    expect(desk.arrivals.map((e) => [e.roomNumber, e.roomTypeName])).toEqual([
      ['201', 'Family'],
      ['101', 'Double'],
    ]);
    expect(names(desk.inHouse)).toEqual(['Odlazi danas', 'Rana ptica']);
    expect(names(desk.departures)).toEqual(['Odlazi danas']);
    expect(desk.checkedInToday).toBe(1);
    expect(desk.checkedOutToday).toBe(1);
    expect(desk.rooms).toEqual({ total: 3, ready: 1, occupied: 2, outOfOrder: 0 });

    // Today's arrival is held 101, where yesterday's guest still is.
    const due = desk.arrivals[1];
    if (due === undefined) throw new Error('no second arrival');
    expect(await checkIn(due.reservation.id)).toEqual({
      kind: 'err',
      error: { kind: 'RoomOccupied', id: h.room101, number: '101' },
    });
  });

  it('shows one room with its stays, newest first, without those that never were', async () => {
    const past = await booked('Bila', { departure: day('2026-12-11') });
    must('check-in', await checkIn(past.id));
    at('2026-12-11T08:00:00Z');
    must('check-out', await checkOut(past.id));
    const cancelled = await booked('Otkazano', {
      roomId: h.room101,
      arrival: day('2026-12-12'),
      departure: day('2026-12-13'),
    });
    await setStatus(cancelled.id, 'cancelled');
    await booked('Dolazi', {
      roomId: h.room101,
      arrival: day('2026-12-13'),
      departure: day('2026-12-15'),
    });
    await booked('Predaleko', {
      roomId: h.room101,
      arrival: day('2027-01-20'),
      departure: day('2027-01-21'),
    });

    const room = await read((tx) => readRoom(tx, deps(), h.hotel, h.room101));
    expect(room?.entry).toMatchObject({
      status: 'dirty',
      guest: null,
      next: { guestName: 'Dolazi' },
      roomTypeName: 'Double',
    });
    expect(room?.stays.map((s) => [s.guestName, s.status])).toEqual([
      ['Dolazi', 'booked'],
      ['Bila', 'checked-out'],
    ]);
    expect(await read((tx) => readRoom(tx, deps(), h.hotel, UNKNOWN_ID as RoomId))).toBeNull();
  });
});

describe('what the database itself refuses', () => {
  it('keeps the moments of a stay in step with its status', async () => {
    const ana = await booked('Ana Anić');
    // In the house without a moment of check-in.
    expect(
      await constraintOf(
        rawUpdate(sql`update app.room_reservations set status = 'in-house' where id = ${ana.id}`),
      ),
    ).toBe('room_reservations_stay_consistency_check');
    // A moment of check-in on a reservation that is only booked.
    expect(
      await constraintOf(
        rawUpdate(sql`update app.room_reservations set checked_in_at = now() where id = ${ana.id}`),
      ),
    ).toBe('room_reservations_stay_consistency_check');
    // Gone before coming.
    expect(
      await constraintOf(
        rawUpdate(
          sql`update app.room_reservations set status = 'checked-out', checked_in_at = now(), checked_out_at = now() - interval '1 hour' where id = ${ana.id}`,
        ),
      ),
    ).toBe('room_reservations_stay_consistency_check');
  });

  it('counts a guest in the house as holding the room', async () => {
    const ana = await booked('Ana Anić');
    const other = await booked('Drugi', { roomId: h.room102 });
    must('check-in', await checkIn(ana.id));
    expect(
      await constraintOf(
        rawUpdate(
          sql`update app.room_reservations set room_id = ${h.room101} where id = ${other.id}`,
        ),
      ),
    ).toBe('room_reservations_no_double_hold');
  });

  it('wants all of "out of order" or none of it, and a known cleaning state', async () => {
    expect(
      await constraintOf(
        rawUpdate(sql`update app.rooms set out_of_order_reason = 'Leak' where id = ${h.room101}`),
      ),
    ).toBe('rooms_out_of_order_consistency_check');
    expect(
      await constraintOf(
        rawUpdate(
          sql`update app.rooms set housekeeping_status = 'occupied' where id = ${h.room101}`,
        ),
      ),
    ).toBe('rooms_housekeeping_status_check');
  });

  it('lets nobody rewrite the price or the type of a stay once the guest is in the house', async () => {
    // Until the guest arrives both can be written, since migration 0011
    // (changing-terms.integration.test.ts). From check-in on the nights are
    // sold at the stay's price, and a trigger holds that for anyone.
    const ana = await booked('Ana Anić');
    expect((await checkIn(ana.id)).kind).toBe('ok');
    expect(
      await constraintOf(
        rawUpdate(sql`update app.room_reservations set rate_amount = 1 where id = ${ana.id}`),
      ),
    ).toBe('room_reservations_terms_fixed_after_check_in');
    expect(
      await constraintOf(
        rawUpdate(
          sql`update app.room_reservations set room_type_id = ${h.family} where id = ${ana.id}`,
        ),
      ),
    ).toBe('room_reservations_terms_fixed_after_check_in');
    // The currency of the price is written by nobody, at any time.
    await expect(
      rawUpdate(sql`update app.room_reservations set rate_currency = 'USD' where id = ${ana.id}`),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('two receptionists at once', () => {
  it('put one guest into a room that both chose', async () => {
    const room103 = must(
      'room 103',
      await asA(() =>
        createRoom(userDb, deps(), {
          businessUnitId: h.hotel,
          roomTypeId: h.double,
          number: '103',
          floor: 1,
        }),
      ),
    ).id;
    const first = await booked('Prvi', { roomId: h.room101 });
    const second = await booked('Drugi', { roomId: h.room102 });

    const results = await Promise.all([
      checkIn(first.id, { roomId: room103 }),
      checkIn(second.id, { roomId: room103 }),
    ]);
    expect(results.map((r) => r.kind).sort()).toEqual(['err', 'ok']);
    const refused = results.find((r) => !isOk(r));
    // Whoever came second finds a guest in the room.
    expect(refused && !isOk(refused) && refused.error.kind).toBe('RoomOccupied');
    expect((await board()).find((r) => r[0] === '103')?.[1]).toBe('occupied');
  });

  it('do not check a guest into a room that is being taken out of order', async () => {
    const ana = await booked('Ana Anić');
    const [taken, arrived] = await Promise.all([outOfOrder(h.room101), checkIn(ana.id)]);
    // Either the room went first and the guest's hold moved to 102, or the guest was
    // in first and the room stays in service. Never a guest in a room out of order.
    const after = await board();
    const room101 = after.find((r) => r[0] === '101');
    if (isOk(taken)) {
      expect(room101?.[1]).toBe('out-of-order');
      expect((await reservation(ana.id)).roomNumber).toBe('102');
      expect(isOk(arrived) ? arrived.value.roomNumber : arrived.error.kind).toMatch(
        /^(102|RoomOutOfOrder)$/,
      );
    } else {
      expect(taken.error.kind).toBe('RoomOccupied');
      expect(room101).toEqual(['101', 'occupied', 'Ana Anić', null]);
    }
  });
});
