import { randomUUID } from 'node:crypto';
import {
  type RatePlanId,
  type RoomId,
  type RoomReservationId,
  type RoomTypeId,
  money,
  unsafeRoomId,
  unsafeRoomReservationId,
  unsafeRoomTypeId,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CreateReservationInput,
  type TermsPrice,
  changeReservationStatus,
  changeReservationTerms,
  checkInGuest,
  checkOutGuest,
  createReservation,
  deactivateRatePlan,
  findReservationDetails,
  readGuestBill,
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
  billSetup,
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
 * Changing the room type, the rate plan and the price of a reservation
 * that has not arrived (docs/modules/accommodation.md, section of that
 * name; ADR 0024, "Changing a stay"), against a real database.
 *
 * The hotel has two doubles (101, 102; two people, 118.00 a night) and
 * one family room (201; four people, 198.00). Its plans: Flexible rate
 * (the price as it is), Non-refundable (12 % less), Half board (22 %
 * more). It is ten in the morning in Zagreb on 10 December 2026.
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
  clock = testClock('2026-12-10T09:00:00Z');
  h = await hotel(userDb, clock);
  await billSetup(userDb, clock, h);
});

afterAll(async () => {
  await cleanupAccommodationTestData(superuserDb);
});

const deps = () => accommodationDeps(clock);
const inA = <T>(fn: (tx: TenantTx) => Promise<T>) => asA(() => withTenantTx(userDb, fn));

/** Two adults in a double at the flexible rate from the 12th to the 14th, unless said otherwise. */
async function booked(guestName: string, overrides: Partial<CreateReservationInput> = {}) {
  const made = await asA(() =>
    createReservation(userDb, deps(), {
      businessUnitId: h.hotel,
      clientRequestId: randomUUID(),
      guestName,
      adults: 2,
      roomTypeId: h.double,
      arrival: day('2026-12-12'),
      departure: day('2026-12-14'),
      ratePlanId: h.flexible,
      ...overrides,
    }),
  );
  return must(`reservation for ${guestName}`, made).reservation;
}

type Change = { roomTypeId?: RoomTypeId; ratePlanId?: RatePlanId; roomId?: RoomId };
const change = (
  id: RoomReservationId,
  price: TermsPrice,
  what: Change = {},
  options: { as?: typeof asA; unit?: typeof h.hotel } = {},
) =>
  (options.as ?? asA)(() =>
    changeReservationTerms(userDb, deps(), {
      businessUnitId: options.unit ?? h.hotel,
      id,
      price,
      ...what,
    }),
  );

async function detailsOf(id: RoomReservationId) {
  const details = await inA((tx) => findReservationDetails(tx, h.hotel, id));
  if (details === null) throw new Error('no such reservation');
  return details;
}
/** Type, plan, room and price per night in cents, as a test compares them. */
const termsOf = async (id: RoomReservationId) => {
  const d = await detailsOf(id);
  return [d.roomTypeName, d.ratePlanName, d.roomNumber, d.reservation.rate.amount];
};

describe('a reservation that has not arrived', () => {
  it('is upgraded to a family room at the price it has, and its room is free again', async () => {
    const ana = await booked('Ana Anić', { roomId: h.room101 });
    clock.now = new Date('2026-12-10T10:30:00Z');

    const upgraded = must('upgrade', await change(ana.id, 'keep', { roomTypeId: h.family }));
    expect(upgraded).toMatchObject({
      roomTypeName: 'Family',
      ratePlanName: 'Flexible rate',
      roomNumber: '201',
      movedFromRoom: '101',
    });
    expect(upgraded.reservation.rate).toEqual(money(11800n, 'EUR'));
    expect(upgraded.reservation.status).toBe('booked');
    expect(upgraded.reservation.changeHistory).toEqual([
      {
        kind: 'terms',
        at: '2026-12-10T10:30:00.000Z',
        by: ACC_USER_A,
        from: {
          roomType: 'Double',
          ratePlan: 'Flexible rate',
          room: '101',
          rateAmount: '11800',
          rateCurrency: 'EUR',
        },
        to: {
          roomType: 'Family',
          ratePlan: 'Flexible rate',
          room: '201',
          rateAmount: '11800',
          rateCurrency: 'EUR',
        },
      },
    ]);

    // Room 101 holds nobody for those nights now.
    const next = await booked('Borna Babić', { roomId: h.room101 });
    expect((await detailsOf(next.id)).roomNumber).toBe('101');
  });

  it('takes the price a new booking would get, from the type and the plan together', async () => {
    const ana = await booked('Ana Anić');

    // A family room on half board: 198.00 and 22 % more.
    const dearer = must(
      'new price',
      await change(ana.id, 'new', { roomTypeId: h.family, ratePlanId: h.halfBoard }),
    );
    expect(await termsOf(ana.id)).toEqual(['Family', 'Half board', '201', 24156n]);
    expect(dearer.movedFromRoom).toBe('101');

    // The plan alone: the room stays, the price follows when asked.
    const cheaper = must('plan', await change(ana.id, 'new', { ratePlanId: h.nonRefundable }));
    expect(await termsOf(ana.id)).toEqual(['Family', 'Non-refundable', '201', 17424n]);
    expect(cheaper.movedFromRoom).toBeNull();
    // And when not asked: half board at the price it had.
    must('plan kept', await change(ana.id, 'keep', { ratePlanId: h.halfBoard }));
    expect(await termsOf(ana.id)).toEqual(['Family', 'Half board', '201', 17424n]);

    // Back to a double at today's price, into a room named at the desk.
    must(
      'down',
      await change(ana.id, 'new', {
        roomTypeId: h.double,
        ratePlanId: h.flexible,
        roomId: h.room102,
      }),
    );
    expect(await termsOf(ana.id)).toEqual(['Double', 'Flexible rate', '102', 11800n]);
    expect((await detailsOf(ana.id)).reservation.changeHistory).toHaveLength(4);
  });

  it('is charged its nights at the changed price once the guest is in the house', async () => {
    const ana = await booked('Ana Anić', {
      arrival: day('2026-12-10'),
      departure: day('2026-12-12'),
    });
    must('upgrade', await change(ana.id, 'new', { roomTypeId: h.family }));
    must(
      'check-in',
      await asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id: ana.id })),
    );
    const { bill } = must('bill', await inA((tx) => readGuestBill(tx, deps(), h.hotel, ana.id)));
    // Tonight's room night at 198.00, and the tourist tax beside it.
    expect(bill.nights).toBe(1);
    expect(bill.total.amount - bill.touristTax.amount).toBe(19800n);
  });

  it('changes and records nothing when nothing differs, and follows a price that was changed since', async () => {
    const ana = await booked('Ana Anić');
    const before = (await detailsOf(ana.id)).reservation;

    for (const same of [
      await change(ana.id, 'keep'),
      await change(ana.id, 'new'),
      await change(ana.id, 'keep', { roomTypeId: h.double, ratePlanId: h.flexible }),
      await change(ana.id, 'new', { roomId: before.roomId }),
    ]) {
      expect(must('same', same).movedFromRoom).toBeNull();
    }
    const after = (await detailsOf(ana.id)).reservation;
    expect(after.changeHistory).toEqual([]);
    expect(after.updatedAt).toEqual(before.updatedAt);

    // The hotel raises the double's price: the booking keeps its own until someone asks for the new one.
    must(
      'dearer',
      await asA(() =>
        updateRoomType(userDb, deps(), h.hotel, h.double, { rate: money(13000n, 'EUR') }),
      ),
    );
    must('kept', await change(ana.id, 'keep'));
    expect(await termsOf(ana.id)).toEqual(['Double', 'Flexible rate', '101', 11800n]);
    must('repriced', await change(ana.id, 'new'));
    expect(await termsOf(ana.id)).toEqual(['Double', 'Flexible rate', '101', 13000n]);
    expect((await detailsOf(ana.id)).reservation.changeHistory).toHaveLength(1);
  });
});

describe('what stops a change of room type, plan or price', () => {
  it('is people who do not fit, a room that is not free, and a type or plan that is not offered', async () => {
    const four = await booked('Borna Babić', { roomTypeId: h.family, adults: 4 });
    expect(await change(four.id, 'keep', { roomTypeId: h.double })).toMatchObject({
      error: { kind: 'TooManyGuests', capacity: 2 },
    });

    // The one family room is held by those four for the same nights.
    const ana = await booked('Ana Anić', { roomId: h.room101 });
    expect(await change(ana.id, 'keep', { roomTypeId: h.family })).toMatchObject({
      error: { kind: 'NoRoomFree', roomTypeId: h.family },
    });
    expect(await change(ana.id, 'keep', { roomTypeId: h.family, roomId: h.room201 })).toMatchObject(
      { error: { kind: 'RoomNotFree', id: h.room201 } },
    );

    // A room asked for must be of the type the reservation ends up with.
    expect(await change(ana.id, 'keep', { roomId: h.room201 })).toMatchObject({
      error: { kind: 'RoomNotOfType', id: h.room201 },
    });
    expect(
      await change(four.id, 'keep', { roomTypeId: h.double, roomId: h.room201 }),
    ).toMatchObject({ error: { kind: 'TooManyGuests' } });
    const pair = await booked('Cvita Car', {
      roomTypeId: h.family,
      arrival: day('2026-12-20'),
      departure: day('2026-12-22'),
    });
    // The room it has is a family room: it cannot keep it as a double.
    expect(
      await change(pair.id, 'keep', { roomTypeId: h.double, roomId: h.room201 }),
    ).toMatchObject({ error: { kind: 'RoomNotOfType', id: h.room201 } });
    expect(
      await change(pair.id, 'keep', { roomTypeId: h.double, roomId: unsafeRoomId(UNKNOWN_ID) }),
    ).toMatchObject({ error: { kind: 'RoomNotFound' } });

    expect(
      await change(ana.id, 'keep', { roomTypeId: unsafeRoomTypeId(UNKNOWN_ID) }),
    ).toMatchObject({ error: { kind: 'RoomTypeNotFound' } });
    must('plan off', await asA(() => deactivateRatePlan(userDb, deps(), h.hotel, h.halfBoard)));
    expect(await change(ana.id, 'new', { ratePlanId: h.halfBoard })).toMatchObject({
      error: { kind: 'RatePlanInactive', id: h.halfBoard },
    });

    // Nothing of the three reservations moved.
    expect(await termsOf(ana.id)).toEqual(['Double', 'Flexible rate', '101', 11800n]);
    expect(await termsOf(four.id)).toEqual(['Family', 'Flexible rate', '201', 19800n]);
    expect((await detailsOf(pair.id)).reservation.changeHistory).toEqual([]);
  });

  it('is a guest in the house, a stay that is over, and a cancelled booking', async () => {
    const here = await booked('Ana Anić', {
      arrival: day('2026-12-10'),
      departure: day('2026-12-12'),
    });
    must(
      'check-in',
      await asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id: here.id })),
    );
    expect(await change(here.id, 'keep', { roomTypeId: h.family })).toMatchObject({
      error: { kind: 'TermsFixedAfterCheckIn', id: here.id },
    });
    expect(await change(here.id, 'new')).toMatchObject({
      error: { kind: 'TermsFixedAfterCheckIn' },
    });

    must(
      'check-out',
      await asA(() =>
        checkOutGuest(userDb, deps(), {
          businessUnitId: h.hotel,
          id: here.id,
          unpaidReason: 'The company pays by transfer',
        }),
      ),
    );
    expect(await change(here.id, 'keep', { roomTypeId: h.family })).toMatchObject({
      error: { kind: 'ReservationNotChangeable', status: 'checked-out' },
    });

    const cancelled = await booked('Borna Babić');
    must(
      'cancel',
      await asA(() =>
        changeReservationStatus(userDb, deps(), {
          businessUnitId: h.hotel,
          id: cancelled.id,
          status: 'cancelled',
        }),
      ),
    );
    expect(await change(cancelled.id, 'new', { ratePlanId: h.halfBoard })).toMatchObject({
      error: { kind: 'ReservationNotChangeable', status: 'cancelled' },
    });
  });

  it('is another venue or another tenant: the reservation is not found', async () => {
    const ana = await booked('Ana Anić');
    const other = await businessUnit(userDb, asA, h.company, 'Hotel Drugi');
    expect(await change(ana.id, 'keep', { roomTypeId: h.family }, { unit: other })).toMatchObject({
      error: { kind: 'ReservationNotFound' },
    });
    expect(await change(ana.id, 'keep', { roomTypeId: h.family }, { as: asB })).toMatchObject({
      error: { kind: 'BusinessUnitNotFound' },
    });
    expect(
      await change(unsafeRoomReservationId(UNKNOWN_ID), 'keep', { roomTypeId: h.family }),
    ).toMatchObject({ error: { kind: 'ReservationNotFound' } });
    expect(await termsOf(ana.id)).toEqual(['Double', 'Flexible rate', '101', 11800n]);
  });

  it('gives the one family room to one of two bookings that ask for it at once', async () => {
    const ana = await booked('Ana Anić', { roomId: h.room101 });
    const borna = await booked('Borna Babić', { roomId: h.room102 });

    // Both reservations' rows are held until both changes are at them, so
    // that neither can have finished before the other looked. Without the
    // venue's booking lock both would then find room 201 free, and the
    // database would refuse the second.
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held: () => void = () => {};
    const isHeld = new Promise<void>((resolve) => {
      held = resolve;
    });
    const holding = superuserDb.transaction(async (tx) => {
      await tx.execute(
        sql`select 1 from app.room_reservations where id in (${ana.id}, ${borna.id}) for update`,
      );
      held();
      await released;
    });
    await isHeld;
    const both = Promise.all([
      change(ana.id, 'keep', { roomTypeId: h.family }),
      change(borna.id, 'keep', { roomTypeId: h.family }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 400));
    release();
    await holding;

    const outcomes = await both;
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['err', 'ok']);
    expect(outcomes.find((outcome) => outcome.kind === 'err')).toMatchObject({
      error: { kind: 'NoRoomFree' },
    });
    const rooms = [(await termsOf(ana.id))[2], (await termsOf(borna.id))[2]];
    expect(rooms.filter((room) => room === '201')).toHaveLength(1);
  });
});

describe('what the database itself holds of a reservation’s room type, plan and price', () => {
  async function refusal(db: Database, statement: ReturnType<typeof sql>) {
    try {
      if (db === userDb) await asA(() => withTenantTx(userDb, (tx) => tx.execute(statement)));
      else await db.execute(statement);
      return null;
    } catch (e: unknown) {
      const r = e as { code?: string; constraint_name?: string };
      return { code: r.code, constraint: r.constraint_name ?? null };
    }
  }
  const set = (db: Database, id: RoomReservationId, changeSql: string) =>
    refusal(db, sql`update app.room_reservations set ${sql.raw(changeSql)} where id = ${id}`);

  it('lets them be written for a booking, the room with its type, and never the currency', async () => {
    const ana = await booked('Ana Anić');
    expect(await set(userDb, ana.id, 'rate_amount = 9900')).toBeNull();
    expect(await set(userDb, ana.id, `rate_plan_id = '${h.halfBoard}'`)).toBeNull();
    expect(
      await set(userDb, ana.id, `room_type_id = '${h.family}', room_id = '${h.room201}'`),
    ).toBeNull();
    // A type without a room of it, and a negative price, are refused as they always were.
    expect(await set(userDb, ana.id, `room_type_id = '${h.double}'`)).toEqual({
      code: '23503',
      constraint: 'room_reservations_room_of_type_fk',
    });
    expect((await set(userDb, ana.id, 'rate_amount = -1'))?.code).toBe('23514');
    expect(await set(userDb, ana.id, "rate_currency = 'USD'")).toEqual({
      code: '42501',
      constraint: null,
    });
  });

  it('refuses them for anyone once the guest has come, and when the stay is over or cancelled', async () => {
    const here = await booked('Ana Anić', {
      arrival: day('2026-12-10'),
      departure: day('2026-12-12'),
    });
    must(
      'check-in',
      await asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id: here.id })),
    );
    const cancelled = await booked('Borna Babić');
    must(
      'cancel',
      await asA(() =>
        changeReservationStatus(userDb, deps(), {
          businessUnitId: h.hotel,
          id: cancelled.id,
          status: 'cancelled',
        }),
      ),
    );

    const fixed = { code: '23000', constraint: 'room_reservations_terms_fixed_after_check_in' };
    for (const id of [here.id, cancelled.id]) {
      for (const db of [userDb, superuserDb]) {
        expect(await set(db, id, 'rate_amount = 1')).toEqual(fixed);
        expect(await set(db, id, `rate_plan_id = '${h.halfBoard}'`)).toEqual(fixed);
        expect(await set(db, id, `room_type_id = '${h.family}', room_id = '${h.room201}'`)).toEqual(
          fixed,
        );
      }
      // The currency too, for a role that could write it at all.
      expect(await set(superuserDb, id, "rate_currency = 'USD'")).toEqual(fixed);
    }
    // A write that leaves the three as they are is not this rule's business.
    expect(await set(userDb, here.id, 'updated_at = now()')).toBeNull();
  });
});
