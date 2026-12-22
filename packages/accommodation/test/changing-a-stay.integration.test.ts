import { randomUUID } from 'node:crypto';
import type { BusinessUnitId, RoomId, RoomReservationId } from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type AccommodationDeps,
  type CreateReservationInput,
  type GuestParticulars,
  type GuestRegistrationPort,
  type GuestReportOutcome,
  type UpdatableReservationFields,
  addStayGuest,
  changeReservationDates,
  changeReservationRoom,
  changeReservationStatus,
  checkInGuest,
  checkOutGuest,
  createReservation,
  findReservationDetails,
  listStayGuests,
  readGuestBill,
  reportStatusOf,
  updateReservation,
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
 * Changing a stay (docs/modules/accommodation.md, "Changing the dates"
 * and "Correcting the guest"; ADR 0024, "Changing a stay"), against a
 * real database: a guest who stays longer or leaves earlier, a
 * reservation moved to other nights, the guest corrected, and what the
 * database itself holds.
 *
 * The hotel has two doubles (101, 102) and one family room (201). It
 * is ten in the morning in Zagreb on 10 December 2026.
 */

let userDb: Database;
let superuserDb: Database;
let clock: TestClock;
let h: Hotel;

/** What the register of guests was sent, and what it answers next. */
let sent: string[];
let answer: GuestReportOutcome;
const iso = (date: Date) => date.toISOString().slice(0, 10);
const register: GuestRegistrationPort = {
  mode: 'simulated',
  async reportArrival(report) {
    sent.push(`arrival ${report.guest.givenName} until ${iso(report.expectedDeparture)}`);
    return answer;
  },
  async reportDeparture(report) {
    sent.push(`departure ${report.reportId}`);
    return answer;
  },
};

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
  sent = [];
  answer = { kind: 'accepted' };
});

afterAll(async () => {
  await cleanupAccommodationTestData(superuserDb);
});

const deps = (): AccommodationDeps => ({
  ...accommodationDeps(clock),
  guestRegistration: register,
});
const at = (when: string) => {
  clock.now = new Date(when);
};
const inA = <T>(fn: (tx: TenantTx) => Promise<T>) => asA(() => withTenantTx(userDb, fn));

/** Two adults in a double from today to the 12th, unless said otherwise. */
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
const checkIn = (id: RoomReservationId) =>
  asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id }));
async function inHouse(guestName: string, overrides: Partial<CreateReservationInput> = {}) {
  const reservation = await booked(guestName, overrides);
  must('check-in', await checkIn(reservation.id));
  return reservation;
}
const changeDates = (
  id: RoomReservationId,
  dates: { arrival?: string; departure?: string },
  options: { as?: typeof asA; unit?: BusinessUnitId } = {},
) =>
  (options.as ?? asA)(() =>
    changeReservationDates(userDb, deps(), {
      businessUnitId: options.unit ?? h.hotel,
      id,
      ...(dates.arrival === undefined ? {} : { arrival: day(dates.arrival) }),
      ...(dates.departure === undefined ? {} : { departure: day(dates.departure) }),
    }),
  );
const correct = (id: RoomReservationId, fields: Partial<UpdatableReservationFields>) =>
  asA(() => updateReservation(userDb, deps(), { businessUnitId: h.hotel, id, fields }));
const moveToRoom = (id: RoomReservationId, roomId: RoomId) =>
  asA(() => changeReservationRoom(userDb, deps(), { businessUnitId: h.hotel, id, roomId }));

async function detailsOf(id: RoomReservationId) {
  const details = await inA((tx) => findReservationDetails(tx, h.hotel, id));
  if (details === null) throw new Error('no such reservation');
  return details;
}
/** A reservation's dates and room, as a test compares them. */
const stayOf = async (id: RoomReservationId) => {
  const { reservation, roomNumber } = await detailsOf(id);
  return [iso(reservation.arrival), iso(reservation.departure), roomNumber];
};
const billOf = async (id: RoomReservationId) =>
  must('bill', await inA((tx) => readGuestBill(tx, deps(), h.hotel, id))).bill;

const person = (givenName: string, documentNumber: string) =>
  ({
    givenName,
    surname: 'Kovač',
    sex: 'female',
    dateOfBirth: day('1988-05-02'),
    countryOfBirth: 'HRV',
    cityOfBirth: 'Osijek',
    citizenship: 'HRV',
    countryOfResidence: 'DEU',
    cityOfResidence: 'München',
    residenceAddress: null,
    documentType: 'passport',
    documentNumber,
    taxExemption: null,
  }) satisfies GuestParticulars & { documentNumber: string };
const enter = (reservationId: RoomReservationId, givenName: string, documentNumber: string) =>
  asA(() =>
    addStayGuest(userDb, deps(), {
      businessUnitId: h.hotel,
      reservationId,
      particulars: person(givenName, documentNumber),
    }),
  );

describe('a guest in the house', () => {
  it('stays longer in the same room at the same price, and the bill follows', async () => {
    const ana = await inHouse('Ana Anić', { roomId: h.room101 });
    // The morning of the booked departure: the two nights slept.
    at('2026-12-12T07:00:00Z');
    expect((await billOf(ana.id)).nights).toBe(2);

    const changed = must('extension', await changeDates(ana.id, { departure: '2026-12-14' }));
    expect(changed.movedFromRoom).toBeNull();
    expect(changed.roomNumber).toBe('101');
    expect(iso(changed.reservation.departure)).toBe('2026-12-14');
    // One price on a reservation, for every night.
    expect(changed.reservation.rate).toEqual(ana.rate);
    // Tonight is theirs again: three nights, each at the price agreed.
    const bill = await billOf(ana.id);
    expect(bill.nights).toBe(3);
    expect(bill.lines.filter((l) => l.kind === 'night').map((l) => l.key)).toEqual([
      'night:2026-12-10',
      'night:2026-12-11',
      'night:2026-12-12',
    ]);

    expect(changed.reservation.changeHistory).toEqual([
      {
        kind: 'dates',
        at: '2026-12-12T07:00:00.000Z',
        by: ACC_USER_A,
        from: { arrival: '2026-12-10', departure: '2026-12-12', room: '101' },
        to: { arrival: '2026-12-10', departure: '2026-12-14', room: '101' },
      },
    ]);
    // The statuses are as they were: made, checked in.
    expect(changed.reservation.statusHistory.map((e) => e.status)).toEqual(['booked', 'in-house']);
  });

  it('is refused the nights someone else holds the room for, by number and dates and no name', async () => {
    const ana = await inHouse('Ana Anić', { roomId: h.room101 });
    const borna = await booked('Borna Babić', {
      roomId: h.room101,
      arrival: day('2026-12-12'),
      departure: day('2026-12-14'),
    });

    const refused = await changeDates(ana.id, { departure: '2026-12-13' });
    expect(refused).toMatchObject({
      error: {
        kind: 'StayRoomTaken',
        id: h.room101,
        number: '101',
        inTheWay: [
          { number: borna.number, arrival: day('2026-12-12'), departure: day('2026-12-14') },
        ],
      },
    });
    expect(JSON.stringify(refused)).not.toContain('Babić');
    // Nothing was written.
    expect(await stayOf(ana.id)).toEqual(['2026-12-10', '2026-12-12', '101']);
    expect((await detailsOf(ana.id)).reservation.changeHistory).toEqual([]);

    // The reception moves the one who has not arrived, and the guest stays on.
    must('move', await moveToRoom(borna.id, h.room102));
    must('extension', await changeDates(ana.id, { departure: '2026-12-13' }));
    expect(await stayOf(ana.id)).toEqual(['2026-12-10', '2026-12-13', '101']);
  });

  it('leaves earlier, today at the earliest, and never changes the day they came', async () => {
    const ana = await inHouse('Ana Anić', { departure: day('2026-12-14') });
    at('2026-12-12T07:00:00Z');

    expect(await changeDates(ana.id, { departure: '2026-12-11' })).toMatchObject({
      error: { kind: 'DepartureInThePast', departure: day('2026-12-11'), today: day('2026-12-12') },
    });
    expect(await changeDates(ana.id, { arrival: '2026-12-11' })).toMatchObject({
      error: { kind: 'ArrivalFixedAfterCheckIn', id: ana.id },
    });
    expect(await changeDates(ana.id, { departure: '2026-12-10' })).toMatchObject({
      error: { kind: 'InvalidDates', reason: 'departure_not_after_arrival' },
    });

    // Leaving today: the two nights slept, and the room is free for tonight.
    must('leaving today', await changeDates(ana.id, { departure: '2026-12-12' }));
    expect((await billOf(ana.id)).nights).toBe(2);
    const next = await booked('Cvita Car', {
      arrival: day('2026-12-13'),
      departure: day('2026-12-14'),
      roomId: (await detailsOf(ana.id)).reservation.roomId,
    });
    expect(next.roomId).toBe(ana.roomId);
  });

  it('has a changed departure told to the register of guests again', async () => {
    const stay = await booked('Ana Anić');
    must('Ana', await enter(stay.id, 'Ana', 'P1'));
    // Not arrived yet: a change of dates reports nothing.
    must('a night longer', await changeDates(stay.id, { departure: '2026-12-13' }));
    expect(sent).toEqual([]);

    must('check-in', await checkIn(stay.id));
    expect(sent).toEqual(['arrival Ana until 2026-12-13']);

    must('two nights longer', await changeDates(stay.id, { departure: '2026-12-15' }));
    expect(sent).toEqual(['arrival Ana until 2026-12-13', 'arrival Ana until 2026-12-15']);

    // A register that does not answer does not undo the change: the report waits.
    answer = { kind: 'unavailable', reason: 'The register could not be reached.' };
    must('one night back', await changeDates(stay.id, { departure: '2026-12-14' }));
    expect(await stayOf(stay.id)).toEqual(['2026-12-10', '2026-12-14', '101']);
    const guests = await inA((tx) => listStayGuests(tx, h.hotel, stay.id));
    if (guests === null) throw new Error('no such stay');
    expect(guests.guests.map((guest) => reportStatusOf(guest, guests).arrival)).toEqual([
      'pending',
    ]);
  });
});

describe('a reservation that has not arrived', () => {
  const later = { arrival: day('2026-12-12'), departure: day('2026-12-14') };

  it('moves to other nights, keeping its room when it is free and taking another of its type when not', async () => {
    const ana = await booked('Ana Anić', { ...later, roomId: h.room101 });
    const borna = await booked('Borna Babić', {
      roomId: h.room101,
      arrival: day('2026-12-15'),
      departure: day('2026-12-17'),
    });

    // Onto Borna's nights: room 101 is his, so Ana gets 102.
    const moved = must(
      'move',
      await changeDates(ana.id, { arrival: '2026-12-15', departure: '2026-12-17' }),
    );
    expect(moved.movedFromRoom).toBe('101');
    expect(await stayOf(ana.id)).toEqual(['2026-12-15', '2026-12-17', '102']);
    expect(moved.reservation.changeHistory.at(-1)).toMatchObject({
      kind: 'dates',
      from: { arrival: '2026-12-12', departure: '2026-12-14', room: '101' },
      to: { arrival: '2026-12-15', departure: '2026-12-17', room: '102' },
    });

    // Both doubles are now held for those nights: a third finds none.
    const cvita = await booked('Cvita Car', {
      arrival: day('2026-12-20'),
      departure: day('2026-12-22'),
    });
    expect(
      await changeDates(cvita.id, { arrival: '2026-12-16', departure: '2026-12-18' }),
    ).toMatchObject({ error: { kind: 'NoRoomFree', roomTypeId: h.double } });
    expect(await stayOf(cvita.id)).toEqual(['2026-12-20', '2026-12-22', '101']);

    // Only the departure, into nights its own room is free for: it stays where it is.
    const longer = must('longer', await changeDates(borna.id, { departure: '2026-12-19' }));
    expect(longer.movedFromRoom).toBeNull();
    expect(await stayOf(borna.id)).toEqual(['2026-12-15', '2026-12-19', '101']);
  });

  it('takes no new arrival in the past, and the dates it has change and record nothing', async () => {
    const ana = await booked('Ana Anić', later);
    expect(await changeDates(ana.id, { arrival: '2026-12-09' })).toMatchObject({
      error: { kind: 'ArrivalInThePast', arrival: day('2026-12-09'), today: day('2026-12-10') },
    });
    expect(await changeDates(ana.id, { departure: '2027-12-13' })).toMatchObject({
      error: { kind: 'InvalidDates', reason: 'too_long' },
    });
    must('to today', await changeDates(ana.id, { arrival: '2026-12-10' }));

    const before = (await detailsOf(ana.id)).reservation;
    const same = must(
      'same',
      await changeDates(ana.id, { arrival: '2026-12-10', departure: '2026-12-14' }),
    );
    expect(same.movedFromRoom).toBeNull();
    must('nothing asked', await changeDates(ana.id, {}));
    const after = (await detailsOf(ana.id)).reservation;
    expect(after.changeHistory).toHaveLength(1);
    expect(after.updatedAt).toEqual(before.updatedAt);
  });

  it('gives the one free room to one of two that are moved onto the same nights at once', async () => {
    // Room 101 is held for the 16th and 17th; only 102 is free for those nights.
    await booked('Holder', {
      roomId: h.room101,
      arrival: day('2026-12-16'),
      departure: day('2026-12-18'),
    });
    const ana = await booked('Ana Anić', {
      roomId: h.room101,
      arrival: day('2026-12-20'),
      departure: day('2026-12-22'),
    });
    const borna = await booked('Borna Babić', {
      roomId: h.room102,
      arrival: day('2026-12-24'),
      departure: day('2026-12-26'),
    });

    // Both reservations' rows are held until both changes are at them, so
    // that neither can have finished before the other looked. Without the
    // venue's booking lock both would then find room 102 free, and the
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
    const onto = { arrival: '2026-12-16', departure: '2026-12-18' };
    const both = Promise.all([changeDates(ana.id, onto), changeDates(borna.id, onto)]);
    await new Promise((resolve) => setTimeout(resolve, 400));
    release();
    await holding;

    const outcomes = await both;
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['err', 'ok']);
    expect(outcomes.find((outcome) => outcome.kind === 'err')).toMatchObject({
      error: { kind: 'NoRoomFree' },
    });
    const stays = [await stayOf(ana.id), await stayOf(borna.id)];
    expect(stays.filter(([arrival]) => arrival === '2026-12-16')).toEqual([
      ['2026-12-16', '2026-12-18', '102'],
    ]);
  });
});

describe('a stay that is over, cancelled or never came', () => {
  it('changes neither its dates, its guest nor its note', async () => {
    const cancelled = await booked('Ana Anić', {
      arrival: day('2026-12-12'),
      departure: day('2026-12-14'),
    });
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
    const gone = await inHouse('Borna Babić');
    must(
      'check-out',
      await asA(() =>
        checkOutGuest(userDb, deps(), {
          businessUnitId: h.hotel,
          id: gone.id,
          unpaidReason: 'The company pays by transfer',
        }),
      ),
    );

    for (const [id, status] of [
      [cancelled.id, 'cancelled'],
      [gone.id, 'checked-out'],
    ] as const) {
      expect(await changeDates(id, { departure: '2026-12-16' })).toMatchObject({
        error: { kind: 'ReservationNotChangeable', id, status },
      });
      expect(await correct(id, { guestName: 'Someone Else' })).toMatchObject({
        error: { kind: 'ReservationNotChangeable', id, status },
      });
      expect(await correct(id, { requests: 'Charger left behind' })).toMatchObject({
        error: { kind: 'ReservationNotChangeable', id, status },
      });
    }
  });

  it('is not found by another venue or another tenant', async () => {
    const ana = await booked('Ana Anić');
    const unknown = UNKNOWN_ID as RoomReservationId;
    expect(await changeDates(unknown, { departure: '2026-12-13' })).toMatchObject({
      error: { kind: 'ReservationNotFound' },
    });
    expect(await correct(unknown, { adults: 1 })).toMatchObject({
      error: { kind: 'ReservationNotFound' },
    });
    expect(await changeDates(ana.id, { departure: '2026-12-13' }, { as: asB })).toMatchObject({
      error: { kind: 'BusinessUnitNotFound' },
    });
    expect(await stayOf(ana.id)).toEqual(['2026-12-10', '2026-12-12', '101']);
  });
});

describe('correcting the guest of a reservation', () => {
  it('changes only what is given, and records which fields and never their values', async () => {
    const ana = await booked('Ana Anić', { guestEmail: 'ana@example.com' });
    at('2026-12-10T10:30:00Z');

    const corrected = must(
      'correction',
      await correct(ana.id, { guestName: 'Ana Horvat', guestPhone: '+385 91 111 2222' }),
    );
    expect(corrected.reservation).toMatchObject({
      guestName: 'Ana Horvat',
      guestPhone: '+385 91 111 2222',
      guestEmail: 'ana@example.com',
      adults: 2,
    });
    expect(corrected.reservation.changeHistory).toEqual([
      {
        kind: 'guest',
        at: '2026-12-10T10:30:00.000Z',
        by: ACC_USER_A,
        fields: ['guestName', 'guestPhone'],
      },
    ]);
    // Neither the old name nor the new, nor the number, is in what the history keeps.
    const kept = JSON.stringify(corrected.reservation.metadata);
    for (const value of ['Anić', 'Horvat', '111 2222']) expect(kept).not.toContain(value);

    // `null` clears the e-mail; nothing given, or what is there already, changes and records nothing.
    must('cleared', await correct(ana.id, { guestEmail: null }));
    const before = (await detailsOf(ana.id)).reservation;
    expect(before.guestEmail).toBeNull();
    must('nothing', await correct(ana.id, {}));
    must(
      'the same',
      await correct(ana.id, { guestName: 'Ana Horvat', adults: 2, guestEmail: null }),
    );
    const after = (await detailsOf(ana.id)).reservation;
    expect(after.changeHistory).toHaveLength(2);
    expect(after.updatedAt).toEqual(before.updatedAt);
  });

  it('adds, changes and clears the note, and records that it changed and never what it said', async () => {
    const ana = await booked('Ana Anić');
    expect(ana.requests).toBeNull();
    at('2026-12-10T10:30:00Z');

    const noted = must('note', await correct(ana.id, { requests: 'Arrives at 23:00' }));
    expect(noted.reservation.requests).toBe('Arrives at 23:00');
    at('2026-12-10T11:00:00Z');
    const changed = must(
      'changed',
      await correct(ana.id, {
        requests: 'Arrives at 23:00. Feather allergy.',
        guestPhone: '+385 91 111 2222',
      }),
    );
    expect(changed.reservation).toMatchObject({
      requests: 'Arrives at 23:00. Feather allergy.',
      guestName: 'Ana Anić',
    });
    expect(changed.reservation.changeHistory).toEqual([
      { kind: 'guest', at: '2026-12-10T10:30:00.000Z', by: ACC_USER_A, fields: ['requests'] },
      {
        kind: 'guest',
        at: '2026-12-10T11:00:00.000Z',
        by: ACC_USER_A,
        fields: ['guestPhone', 'requests'],
      },
    ]);
    // What the note says is in one place, the reservation, and not in what the history keeps.
    const kept = JSON.stringify(changed.reservation.metadata);
    for (const value of ['23:00', 'Feather', 'allergy']) expect(kept).not.toContain(value);

    // The same note again changes and records nothing; `null` clears it.
    const before = (await detailsOf(ana.id)).reservation;
    must('the same', await correct(ana.id, { requests: 'Arrives at 23:00. Feather allergy.' }));
    expect((await detailsOf(ana.id)).reservation.updatedAt).toEqual(before.updatedAt);
    const cleared = must('cleared', await correct(ana.id, { requests: null }));
    expect(cleared.reservation.requests).toBeNull();
    expect(cleared.reservation.changeHistory).toHaveLength(3);

    // A guest in the house too: the note is for as long as the room is held.
    const here = await inHouse('Borna Babić');
    expect(
      must('in house', await correct(here.id, { requests: 'Late check-out asked' })).reservation
        .requests,
    ).toBe('Late check-out asked');
    // Another tenant does not find the venue.
    expect(
      await asB(() =>
        updateReservation(userDb, deps(), {
          businessUnitId: h.hotel,
          id: ana.id,
          fields: { requests: 'Theirs' },
        }),
      ),
    ).toMatchObject({ error: { kind: 'BusinessUnitNotFound' } });
    expect((await detailsOf(ana.id)).reservation.requests).toBeNull();
  });

  it('keeps the people within the room and not below the guests already entered', async () => {
    const pair = await booked('Ana Anić');
    expect(await correct(pair.id, { adults: 3 })).toMatchObject({
      error: { kind: 'TooManyGuests', capacity: 2 },
    });
    expect(await correct(pair.id, { adults: 2, children: 1 })).toMatchObject({
      error: { kind: 'TooManyGuests', capacity: 2 },
    });
    expect(await correct(pair.id, { adults: 0 })).toMatchObject({
      error: { kind: 'InvalidGuests' },
    });
    expect(await correct(pair.id, { children: -1 })).toMatchObject({
      error: { kind: 'InvalidGuests' },
    });
    expect(await correct(pair.id, { adults: 1.5 })).toMatchObject({
      error: { kind: 'InvalidGuests' },
    });
    // One adult and one child fit a double.
    must('a child', await correct(pair.id, { adults: 1, children: 1 }));

    const family = await booked('Borna Babić', { roomTypeId: h.family, adults: 3 });
    must('Ana', await enter(family.id, 'Ana', 'P1'));
    must('Iva', await enter(family.id, 'Iva', 'P2'));
    expect(await correct(family.id, { adults: 1 })).toMatchObject({
      error: { kind: 'FewerThanGuestsEntered', entered: 2 },
    });
    must('two', await correct(family.id, { adults: 2 }));
    expect((await detailsOf(family.id)).reservation.adults).toBe(2);
  });

  it('moves the tourist tax of a guest in the house with the number of adults', async () => {
    const family = await inHouse('Borna Babić', { roomTypeId: h.family, adults: 2 });
    // Winter: 1.33 a night for each adult nobody has entered yet.
    expect((await billOf(family.id)).touristTax.amount).toBe(266n);
    must('a third adult', await correct(family.id, { adults: 3 }));
    expect((await billOf(family.id)).touristTax.amount).toBe(399n);
  });
});

describe('what the database itself holds of a changed stay', () => {
  async function refusal(statement: ReturnType<typeof sql>) {
    try {
      await asA(() => withTenantTx(userDb, (tx) => tx.execute(statement)));
      return null;
    } catch (e: unknown) {
      const r = e as { code?: string; constraint_name?: string };
      return { code: r.code, constraint: r.constraint_name ?? null };
    }
  }
  const set = (id: RoomReservationId, change: string) =>
    refusal(sql`update app.room_reservations set ${sql.raw(change)} where id = ${id}`);

  it('lets the dates and the guest be written, within the rules that were always there', async () => {
    const ana = await booked('Ana Anić', { roomId: h.room101 });
    await booked('Borna Babić', {
      roomId: h.room101,
      arrival: day('2026-12-14'),
      departure: day('2026-12-16'),
    });

    expect(await set(ana.id, "departure = '2026-12-13'")).toBeNull();
    expect(await set(ana.id, "guest_name = 'Ana Horvat', adults = 1, children = 1")).toBeNull();
    expect(await set(ana.id, "departure = '2026-12-10'")).toEqual({
      code: '23514',
      constraint: 'room_reservations_dates_check',
    });
    expect(await set(ana.id, 'adults = 0')).toEqual({
      code: '23514',
      constraint: 'room_reservations_guests_check',
    });
    expect(await set(ana.id, "guest_name = ''")).toEqual({
      code: '23514',
      constraint: 'room_reservations_guest_name_check',
    });
    // The note, since migration 0009: within the bounds it always had.
    expect(await set(ana.id, "requests = 'Arrives at 23:00'")).toBeNull();
    expect(await set(ana.id, 'requests = null')).toBeNull();
    expect(await set(ana.id, "requests = ''")).toEqual({
      code: '23514',
      constraint: 'room_reservations_requests_check',
    });
    expect(await set(ana.id, `requests = '${'x'.repeat(501)}'`)).toEqual({
      code: '23514',
      constraint: 'room_reservations_requests_check',
    });
    // Onto a night the room is held for by someone else.
    expect(await set(ana.id, "departure = '2026-12-15'")).toEqual({
      code: '23P01',
      constraint: 'room_reservations_no_double_hold',
    });
  });

  it('still lets nobody rewrite the channel, the number or the currency of the price', async () => {
    // The price, the type and the plan may be written since migration 0011, for a
    // reservation that has not arrived: changing-terms.integration.test.ts.
    const ana = await booked('Ana Anić');
    for (const change of ["channel = 'Corporate'", 'number = 99', "rate_currency = 'USD'"]) {
      expect([change, await set(ana.id, change)]).toEqual([
        change,
        { code: '42501', constraint: null },
      ]);
    }
    expect(
      await refusal(sql`delete from app.room_reservations where id = ${ana.id}`),
    ).toMatchObject({ code: '42501' });
  });

  it('refuses new dates for a stay that is over, and a new arrival once the guest has come, for anyone', async () => {
    const cancelled = await booked('Ana Anić', {
      arrival: day('2026-12-12'),
      departure: day('2026-12-14'),
    });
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
    expect(await set(cancelled.id, "departure = '2026-12-15'")).toEqual({
      code: '23000',
      constraint: 'room_reservations_final_dates_immutable',
    });
    expect(await set(cancelled.id, "arrival = '2026-12-11'")).toEqual({
      code: '23000',
      constraint: 'room_reservations_final_dates_immutable',
    });

    const here = await inHouse('Borna Babić');
    expect(await set(here.id, "arrival = '2026-12-11'")).toEqual({
      code: '23000',
      constraint: 'room_reservations_arrival_fixed_after_check_in',
    });
    expect(await set(here.id, "departure = '2026-12-13'")).toBeNull();

    // As the superuser too: the rule is the table's, not a role's.
    const asSuperuser = async (statement: ReturnType<typeof sql>) => {
      try {
        await superuserDb.execute(statement);
        return null;
      } catch (e: unknown) {
        return (e as { constraint_name?: string }).constraint_name ?? null;
      }
    };
    expect(
      await asSuperuser(
        sql`update app.room_reservations set departure = '2026-12-16' where id = ${cancelled.id}`,
      ),
    ).toBe('room_reservations_final_dates_immutable');
  });
});
