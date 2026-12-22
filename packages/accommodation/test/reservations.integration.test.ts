import { randomUUID } from 'node:crypto';
import { type RoomId, type RoomReservationId, type RoomTypeId, isOk, money } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CreateReservationInput,
  type ReservationStatusChange,
  changeReservationRoom,
  changeReservationStatus,
  createReservation,
  deactivateRatePlan,
  deactivateRoom,
  deactivateRoomType,
  findReservationDetails,
  listReservations,
  reactivateRoom,
  readBookingOptions,
  readRoomBoard,
  readRoomChoices,
  updateRatePlan,
  updateRoomType,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  type Hotel,
  type TestClock,
  UNKNOWN_ID,
  accommodationDeps,
  asA,
  asB,
  businessUnit,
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
 * Reservations: making one, its status, and the room it holds
 * (docs/modules/accommodation.md; ADR 0024). Against a real database.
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

/** A reservation for Ana in a double from the 12th to the 14th, unless said otherwise. */
function book(overrides: Partial<CreateReservationInput> = {}) {
  return asA(() =>
    createReservation(userDb, deps(), {
      businessUnitId: h.hotel,
      clientRequestId: randomUUID(),
      guestName: 'Ana Anić',
      adults: 2,
      roomTypeId: h.double,
      arrival: day('2026-12-12'),
      departure: day('2026-12-14'),
      ratePlanId: h.flexible,
      ...overrides,
    }),
  );
}
const booked = async (overrides: Partial<CreateReservationInput> = {}) =>
  must('reservation', await book(overrides));

const setStatus = (id: RoomReservationId, status: ReservationStatusChange, note?: string) =>
  asA(() =>
    changeReservationStatus(userDb, deps(), {
      businessUnitId: h.hotel,
      id,
      status,
      ...(note === undefined ? {} : { note }),
    }),
  );
const move = (id: RoomReservationId, roomId: RoomId) =>
  asA(() => changeReservationRoom(userDb, deps(), { businessUnitId: h.hotel, id, roomId }));
const allReservations = () => read((tx) => listReservations(tx, h.hotel, {}, null, 50));

describe('making a reservation', () => {
  it('holds a room at once and fixes the price of a night', async () => {
    const made = await book({
      guestEmail: 'ana@example.com',
      guestPhone: '+385 91 000 0000',
      children: 0,
      ratePlanId: h.halfBoard,
      channel: 'Direct website',
      requests: 'Quiet room',
    });
    expect(isOk(made)).toBe(true);
    if (!isOk(made)) return;

    expect(made.value.repeated).toBe(false);
    expect(made.value.roomNumber).toBe('101');
    expect(made.value.roomTypeName).toBe('Double');
    expect(made.value.ratePlanName).toBe('Half board');
    expect(made.value.reservation).toMatchObject({
      number: 1,
      status: 'booked',
      guestName: 'Ana Anić',
      guestEmail: 'ana@example.com',
      adults: 2,
      children: 0,
      roomTypeId: h.double,
      roomId: h.room101,
      arrival: day('2026-12-12'),
      departure: day('2026-12-14'),
      // 118.00 with half board, 22 % more.
      rate: money(14396n, 'EUR'),
      channel: 'Direct website',
      requests: 'Quiet room',
      createdBy: ACC_USER_A,
    });
    expect(made.value.reservation.statusHistory).toEqual([
      { status: 'booked', at: '2026-12-10T09:00:00.000Z', by: ACC_USER_A, note: null },
    ]);

    // The next guest for the same nights gets the next room and number.
    const second = await booked({ guestName: 'Ivo Ivić', ratePlanId: h.nonRefundable });
    expect([second.roomNumber, second.reservation.number]).toEqual(['102', 2]);
    expect(second.reservation.rate).toEqual(money(10384n, 'EUR'));
    expect(second.reservation.channel).toBe('Phone and email');

    // Taken at the desk with the guest's word: confirmed from the start.
    const atDesk = await booked({ roomTypeId: h.family, status: 'confirmed' });
    expect(atDesk.reservation.status).toBe('confirmed');
    expect(atDesk.reservation.statusHistory.map((e) => e.status)).toEqual(['confirmed']);

    // A later change of the price or of the plan touches neither.
    must(
      'new price',
      await asA(() =>
        updateRoomType(userDb, deps(), h.hotel, h.double, { rate: money(15000n, 'EUR') }),
      ),
    );
    must(
      'new plan',
      await asA(() => updateRatePlan(userDb, deps(), h.hotel, h.halfBoard, { adjustmentBp: 5000 })),
    );
    const after = await read((tx) =>
      findReservationDetails(tx, h.hotel, made.value.reservation.id),
    );
    expect(after?.reservation.rate).toEqual(money(14396n, 'EUR'));
  });

  it('makes a repeated request once', async () => {
    const id = randomUUID();
    const first = await booked({ clientRequestId: id });
    const again = await booked({ clientRequestId: id.toUpperCase(), guestName: 'Netko drugi' });

    expect(again.repeated).toBe(true);
    expect(again.reservation.id).toBe(first.reservation.id);
    expect(again.reservation.guestName).toBe('Ana Anić');
    expect((await allReservations()).reservations).toHaveLength(1);
  });

  it('refuses what cannot be a stay', async () => {
    expect(await book({ roomTypeId: UNKNOWN_ID as RoomTypeId })).toMatchObject({
      error: { kind: 'RoomTypeNotFound' },
    });
    expect(await book({ departure: day('2026-12-12') })).toEqual({
      kind: 'err',
      error: { kind: 'InvalidDates', reason: 'departure_not_after_arrival' },
    });
    expect(await book({ departure: day('2026-12-11') })).toMatchObject({
      error: { reason: 'departure_not_after_arrival' },
    });
    expect(await book({ departure: day('2027-12-13') })).toMatchObject({
      error: { kind: 'InvalidDates', reason: 'too_long' },
    });
    expect(await book({ arrival: new Date('2026-12-12T10:00:00Z') })).toMatchObject({
      error: { kind: 'InvalidDates', reason: 'not_calendar_dates' },
    });
    expect(await book({ adults: 0 })).toMatchObject({ error: { kind: 'InvalidGuests' } });
    expect(await book({ adults: 1.5 })).toMatchObject({ error: { kind: 'InvalidGuests' } });
    expect(await book({ adults: 2, children: 1 })).toEqual({
      kind: 'err',
      error: { kind: 'TooManyGuests', capacity: 2 },
    });
    // A family room sleeps four.
    expect(isOk(await book({ roomTypeId: h.family, adults: 2, children: 2 }))).toBe(true);

    must('plan off', await asA(() => deactivateRatePlan(userDb, deps(), h.hotel, h.halfBoard)));
    expect(await book({ ratePlanId: h.halfBoard })).toMatchObject({
      error: { kind: 'RatePlanInactive' },
    });

    expect((await allReservations()).reservations).toHaveLength(1);
  });

  it('knows today by the venue’s calendar, not the server’s', async () => {
    // 23:30 UTC on the 10th is half past midnight on the 11th in Zagreb.
    clock.now = new Date('2026-12-10T23:30:00Z');
    expect(await book({ arrival: day('2026-12-10'), departure: day('2026-12-12') })).toEqual({
      kind: 'err',
      error: { kind: 'ArrivalInThePast', arrival: day('2026-12-10'), today: day('2026-12-11') },
    });
    // Arriving today is not the past.
    expect(isOk(await book({ arrival: day('2026-12-11'), departure: day('2026-12-12') }))).toBe(
      true,
    );
  });

  it('holds the room that was asked for, if it can be held', async () => {
    const asked = await booked({ roomId: h.room102 });
    expect(asked.roomNumber).toBe('102');

    expect(await book({ roomId: h.room102 })).toEqual({
      kind: 'err',
      error: { kind: 'RoomNotFree', id: h.room102 },
    });
    expect(await book({ roomId: h.room201 })).toEqual({
      kind: 'err',
      error: { kind: 'RoomNotOfType', id: h.room201, roomTypeId: h.double },
    });
    expect(await book({ roomId: UNKNOWN_ID as RoomId })).toMatchObject({
      error: { kind: 'RoomNotFound' },
    });
    must('room off', await asA(() => deactivateRoom(userDb, deps(), h.hotel, h.room101)));
    expect(await book({ roomId: h.room101 })).toEqual({
      kind: 'err',
      error: { kind: 'RoomInactive', id: h.room101 },
    });
    // With 101 out of use and 102 held, no double is left.
    expect(await book()).toEqual({
      kind: 'err',
      error: { kind: 'NoRoomFree', roomTypeId: h.double },
    });
  });
});

describe('no room is held twice for one night', () => {
  it('refuses a stay when every room of the type is held for one of its nights', async () => {
    await booked(); // 101, 12th to 14th
    await booked(); // 102, 12th to 14th

    expect(await book()).toEqual({
      kind: 'err',
      error: { kind: 'NoRoomFree', roomTypeId: h.double },
    });
    // One shared night is enough.
    expect(await book({ arrival: day('2026-12-13'), departure: day('2026-12-16') })).toMatchObject({
      error: { kind: 'NoRoomFree' },
    });
    expect(await book({ arrival: day('2026-12-11'), departure: day('2026-12-13') })).toMatchObject({
      error: { kind: 'NoRoomFree' },
    });

    // The night of departure is free for the next guest, and so is the
    // night before arrival.
    const after = await booked({ arrival: day('2026-12-14'), departure: day('2026-12-15') });
    const before = await booked({ arrival: day('2026-12-11'), departure: day('2026-12-12') });
    expect([after.roomNumber, before.roomNumber]).toEqual(['101', '101']);
    // Another type has its own rooms.
    expect((await booked({ roomTypeId: h.family })).roomNumber).toBe('201');
  });

  it('gives the last room to one of two receptionists who take it at once', async () => {
    await booked(); // 101 is gone; 102 is the last double.
    const outcomes = await Promise.all([book({ guestName: 'Prvi' }), book({ guestName: 'Drugi' })]);

    expect(outcomes.filter((o) => isOk(o))).toHaveLength(1);
    expect(outcomes.find((o) => !isOk(o))).toEqual({
      kind: 'err',
      error: { kind: 'NoRoomFree', roomTypeId: h.double },
    });

    const all = (await allReservations()).reservations;
    expect(all.map((r) => r.roomNumber).sort()).toEqual(['101', '102']);
    expect(all.map((r) => r.reservation.number).sort()).toEqual([1, 2]);
  });

  it('serves five at once from two rooms: two get one each, with numbers of their own', async () => {
    const outcomes = await Promise.all(
      ['A', 'B', 'C', 'D', 'E'].map((guestName) => book({ guestName })),
    );
    const made = outcomes.flatMap((o) => (isOk(o) ? [o.value] : []));

    expect(made).toHaveLength(2);
    expect(made.map((r) => r.roomNumber).sort()).toEqual(['101', '102']);
    expect(made.map((r) => r.reservation.number).sort()).toEqual([1, 2]);
    expect(outcomes.filter((o) => !isOk(o) && o.error.kind === 'NoRoomFree')).toHaveLength(3);
  });

  it('is held by the database itself, and so are the currency of the price and the number', async () => {
    const first = await booked();
    const refusal = async (statement: ReturnType<typeof sql>) => {
      try {
        await asA(() => withTenantTx(userDb, (tx) => tx.execute(statement)));
        return null;
      } catch (e: unknown) {
        const r = e as { code?: string; constraint_name?: string };
        return { code: r.code, constraint: r.constraint_name ?? null };
      }
    };
    const copy = (status: string, arrival: string, departure: string, number: number) => sql`
      insert into app.room_reservations (
        tenant_id, business_unit_id, number, guest_name, adults, room_type_id, room_id,
        arrival, departure, rate_plan_id, rate_amount, rate_currency, channel, status,
        client_request_id, created_by
      )
      select tenant_id, business_unit_id, ${number}, 'Mimo servisa', 1, room_type_id, room_id,
             ${arrival}::date, ${departure}::date, rate_plan_id, rate_amount, rate_currency,
             'Walk-in', ${status}, ${randomUUID()}::uuid, created_by
      from app.room_reservations where id = ${first.reservation.id}`;

    // Going around the services: the same room, one night in common.
    expect(await refusal(copy('booked', '2026-12-13', '2026-12-15', 2))).toEqual({
      code: '23P01',
      constraint: 'room_reservations_no_double_hold',
    });
    expect(await refusal(copy('confirmed', '2026-12-12', '2026-12-13', 2))).toMatchObject({
      code: '23P01',
    });
    // A cancelled one holds nothing, and the day of departure is free.
    expect(await refusal(copy('cancelled', '2026-12-12', '2026-12-14', 2))).toBeNull();
    expect(await refusal(copy('booked', '2026-12-14', '2026-12-15', 3))).toBeNull();

    // The dates and the guest can be written since migration 0008
    // (changing-a-stay.integration.test.ts), and the room type, the plan and
    // the price of a reservation that has not arrived since 0011
    // (changing-terms.integration.test.ts). The currency and the number cannot.
    const id = first.reservation.id;
    expect(
      await refusal(sql`update app.room_reservations set rate_currency = 'USD' where id = ${id}`),
    ).toMatchObject({ code: '42501' });
    expect(
      await refusal(sql`update app.room_reservations set number = 99 where id = ${id}`),
    ).toMatchObject({ code: '42501' });
    expect(await refusal(sql`delete from app.room_reservations where id = ${id}`)).toMatchObject({
      code: '42501',
    });
    // A room of another type cannot be put under a reservation.
    expect(
      await refusal(sql`update app.room_reservations set room_id = ${h.room201} where id = ${id}`),
    ).toEqual({ code: '23503', constraint: 'room_reservations_room_of_type_fk' });
  });
});

describe('a reservation’s status', () => {
  it('is confirmed, and cancelling frees the room for someone else', async () => {
    const first = await booked();
    await booked(); // 102

    clock.now = new Date('2026-12-10T11:00:00Z');
    const confirmed = must('confirm', await setStatus(first.reservation.id, 'confirmed'));
    expect(confirmed.reservation.status).toBe('confirmed');
    // Still held.
    expect(await book()).toMatchObject({ error: { kind: 'NoRoomFree' } });

    clock.now = new Date('2026-12-11T08:00:00Z');
    const cancelled = must(
      'cancel',
      await setStatus(first.reservation.id, 'cancelled', 'Javio se telefonom'),
    );
    expect(cancelled.reservation.status).toBe('cancelled');
    // It keeps saying which room it held.
    expect(cancelled.roomNumber).toBe('101');
    expect(cancelled.reservation.statusHistory.map((e) => [e.status, e.at, e.by, e.note])).toEqual([
      ['booked', '2026-12-10T09:00:00.000Z', ACC_USER_A, null],
      ['confirmed', '2026-12-10T11:00:00.000Z', ACC_USER_A, null],
      ['cancelled', '2026-12-11T08:00:00.000Z', ACC_USER_A, 'Javio se telefonom'],
    ]);

    expect((await booked({ guestName: 'Novi gost' })).roomNumber).toBe('101');
  });

  it('marks a no-show only once the guest was due, and that frees the room too', async () => {
    const first = await booked();
    expect(await setStatus(first.reservation.id, 'no-show')).toEqual({
      kind: 'err',
      error: {
        kind: 'TooEarlyForNoShow',
        id: first.reservation.id,
        arrival: day('2026-12-12'),
        today: day('2026-12-10'),
      },
    });

    // Late in the evening of the arrival date, in Zagreb.
    clock.now = new Date('2026-12-12T21:00:00Z');
    expect(
      must('no-show', await setStatus(first.reservation.id, 'no-show')).reservation.status,
    ).toBe('no-show');
    const walkIn = await booked({ guestName: 'S ulice', departure: day('2026-12-13') });
    expect(walkIn.roomNumber).toBe('101');
  });

  it('does not change what is final, and setting the same status again does nothing', async () => {
    const first = await booked();
    const id = first.reservation.id;

    must('confirm', await setStatus(id, 'confirmed'));
    const again = must('confirm again', await setStatus(id, 'confirmed', 'ponovno'));
    expect(again.reservation.statusHistory).toHaveLength(2);

    must('cancel', await setStatus(id, 'cancelled'));
    for (const target of ['confirmed', 'no-show'] as const) {
      expect(await setStatus(id, target)).toEqual({
        kind: 'err',
        error: { kind: 'StatusChangeNotAllowed', id, status: 'cancelled' },
      });
    }
    expect(
      must('cancel again', await setStatus(id, 'cancelled')).reservation.statusHistory,
    ).toHaveLength(3);
    expect(await setStatus(UNKNOWN_ID as RoomReservationId, 'cancelled')).toMatchObject({
      error: { kind: 'ReservationNotFound' },
    });
  });
});

describe('the room a reservation holds', () => {
  it('can be changed to a free room of the same type, and to no other', async () => {
    const first = await booked(); // 101
    const id = first.reservation.id;

    const choices = await read((tx) => readRoomChoices(tx, deps(), h.hotel, id));
    expect(isOk(choices) && choices.value.map((c) => [c.room.number, c.held])).toEqual([
      ['101', true],
      ['102', false],
    ]);

    expect(must('move', await move(id, h.room102)).roomNumber).toBe('102');
    expect(must('same room', await move(id, h.room102)).roomNumber).toBe('102');
    expect(await move(id, h.room201)).toEqual({
      kind: 'err',
      error: { kind: 'RoomNotOfType', id: h.room201, roomTypeId: h.double },
    });
    expect(await move(id, UNKNOWN_ID as RoomId)).toMatchObject({ error: { kind: 'RoomNotFound' } });

    const other = await booked({ guestName: 'Ivo Ivić' }); // takes 101
    expect(other.roomNumber).toBe('101');
    expect(await move(id, h.room101)).toEqual({
      kind: 'err',
      error: { kind: 'RoomNotFree', id: h.room101 },
    });
    const none = await read((tx) => readRoomChoices(tx, deps(), h.hotel, id));
    expect(isOk(none) && none.value.map((c) => c.room.number)).toEqual(['102']);

    must('cancel', await setStatus(id, 'cancelled'));
    expect(await move(id, h.room102)).toEqual({
      kind: 'err',
      error: { kind: 'ReservationHoldsNoRoom', id, status: 'cancelled' },
    });
    expect(await read((tx) => readRoomChoices(tx, deps(), h.hotel, id))).toEqual({
      kind: 'ok',
      value: [],
    });
  });

  it('cannot be taken out of use while it is held, nor its type while it has rooms', async () => {
    const first = await booked(); // 101 until the 14th
    await booked({ arrival: day('2026-12-20'), departure: day('2026-12-22'), roomId: h.room101 });

    expect(await asA(() => deactivateRoom(userDb, deps(), h.hotel, h.room101))).toEqual({
      kind: 'err',
      error: { kind: 'RoomIsHeld', id: h.room101, reservations: 2, until: day('2026-12-22') },
    });
    expect(await asA(() => deactivateRoomType(userDb, deps(), h.hotel, h.double))).toEqual({
      kind: 'err',
      error: { kind: 'RoomTypeHasActiveRooms', id: h.double, activeRooms: 2 },
    });

    // A stay that is over holds nothing any more.
    clock.now = new Date('2026-12-23T09:00:00Z');
    expect(first.reservation.status).toBe('booked');
    const off = must(
      'room off',
      await asA(() => deactivateRoom(userDb, deps(), h.hotel, h.room101)),
    );
    expect(off.isActive).toBe(false);

    must('102 off', await asA(() => deactivateRoom(userDb, deps(), h.hotel, h.room102)));
    must('type off', await asA(() => deactivateRoomType(userDb, deps(), h.hotel, h.double)));
    expect(await asA(() => reactivateRoom(userDb, deps(), h.hotel, h.room101))).toEqual({
      kind: 'err',
      error: { kind: 'RoomTypeInactive', id: h.double },
    });
    expect(await book({ arrival: day('2026-12-24'), departure: day('2026-12-25') })).toMatchObject({
      error: { kind: 'RoomTypeInactive' },
    });
  });
});

describe('what the reception reads', () => {
  it('lists the reservations that touch a range of dates, by arrival', async () => {
    const a = await booked({
      guestName: 'A',
      arrival: day('2026-12-12'),
      departure: day('2026-12-14'),
    });
    await booked({ guestName: 'B', arrival: day('2026-12-14'), departure: day('2026-12-16') });
    await booked({ guestName: 'C', arrival: day('2026-12-20'), departure: day('2026-12-21') });
    must('cancel', await setStatus(a.reservation.id, 'cancelled'));

    const names = async (filters: Parameters<typeof listReservations>[2]) =>
      (await read((tx) => listReservations(tx, h.hotel, filters, null, 50))).reservations.map(
        (r) => r.reservation.guestName,
      );
    expect(await names({})).toEqual(['A', 'B', 'C']);
    // Departing on the first day of the range, or arriving on its last, touches it.
    expect(await names({ from: day('2026-12-14'), to: day('2026-12-14') })).toEqual(['A', 'B']);
    expect(await names({ from: day('2026-12-17') })).toEqual(['C']);
    expect(await names({ to: day('2026-12-13') })).toEqual(['A']);
    expect(await names({ statuses: ['booked', 'confirmed'] })).toEqual(['B', 'C']);

    const firstPage = await read((tx) => listReservations(tx, h.hotel, {}, null, 2));
    expect(firstPage.reservations.map((r) => r.reservation.guestName)).toEqual(['A', 'B']);
    const rest = await read((tx) => listReservations(tx, h.hotel, {}, firstPage.nextCursor, 2));
    expect(rest.reservations.map((r) => r.reservation.guestName)).toEqual(['C']);
    expect(rest.nextCursor).toBeNull();
  });

  it('shows each room with its status and who is due into it next', async () => {
    await booked({
      guestName: 'Večeras',
      arrival: day('2026-12-10'),
      departure: day('2026-12-12'),
    });
    await booked({
      guestName: 'Sljedeći',
      arrival: day('2026-12-12'),
      departure: day('2026-12-13'),
      roomId: h.room101,
    });
    await booked({
      guestName: 'Kasnije',
      arrival: day('2026-12-15'),
      departure: day('2026-12-16'),
      roomId: h.room101,
    });

    const board = await read((tx) => readRoomBoard(tx, deps(), h.hotel));
    expect(board?.today).toEqual(day('2026-12-10'));
    expect(
      board?.rooms.map((r) => [
        r.room.number,
        r.roomTypeName,
        r.status,
        r.guest?.guestName ?? null,
        r.next?.guestName ?? null,
      ]),
    ).toEqual([
      // Nobody has been checked in: a reservation does not make a room occupied.
      ['101', 'Double', 'clean', null, 'Večeras'],
      ['102', 'Double', 'clean', null, null],
      ['201', 'Family', 'clean', null, null],
    ]);

    // A guest who never came holds nothing once the stay is over.
    clock.now = new Date('2026-12-12T09:00:00Z');
    const later = await read((tx) => readRoomBoard(tx, deps(), h.hotel));
    expect(later?.rooms[0]).toMatchObject({ guest: null, next: { guestName: 'Sljedeći' } });

    const options = await read((tx) => readBookingOptions(tx, h.hotel));
    expect(options.roomTypes.map((t) => [t.name, t.capacity, t.rate.amount])).toEqual([
      ['Double', 2, 11800n],
      ['Family', 4, 19800n],
    ]);
    expect(options.ratePlans.map((p) => [p.name, p.adjustmentBp])).toEqual([
      ['Flexible rate', 0],
      ['Half board', 2200],
      ['Non-refundable', -1200],
    ]);
    expect(options.channels).toContain('Walk-in');
  });
});

describe('what belongs to whom', () => {
  it('shows another tenant none of the four tables, and another venue none of this one’s', async () => {
    const made = await booked();

    const count = (as: typeof asA, name: string) =>
      as(() =>
        withTenantTx(userDb, async (tx) => {
          const rows = await tx.execute(sql.raw(`select count(*)::int as n from app.${name}`));
          return (rows[0] as { n: number }).n;
        }),
      );
    for (const name of ['room_types', 'rooms', 'room_rate_plans', 'room_reservations']) {
      expect(await count(asA, name), `${name} as its own tenant`).toBeGreaterThan(0);
      expect(await count(asB, name), `${name} as another tenant`).toBe(0);
    }
    expect(
      await asB(() =>
        createReservation(userDb, deps(), {
          businessUnitId: h.hotel,
          clientRequestId: randomUUID(),
          guestName: 'Tuđi',
          adults: 1,
          roomTypeId: h.double,
          arrival: day('2026-12-12'),
          departure: day('2026-12-13'),
          ratePlanId: h.flexible,
        }),
      ),
    ).toMatchObject({ error: { kind: 'BusinessUnitNotFound' } });

    // A second venue of the same tenant.
    const annex = await businessUnit(userDb, asA, h.company, 'Depandansa');
    expect(await read((tx) => findReservationDetails(tx, annex, made.reservation.id))).toBeNull();
    expect(await book({ businessUnitId: annex })).toMatchObject({
      error: { kind: 'RoomTypeNotFound' },
    });
    expect((await read((tx) => readRoomBoard(tx, deps(), annex)))?.rooms).toEqual([]);
    expect((await read((tx) => listReservations(tx, annex, {}, null, 50))).reservations).toEqual(
      [],
    );
  });
});
