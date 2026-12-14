import { randomUUID } from 'node:crypto';
import { type RoomReservationId, isErr, isOk } from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type AccommodationDeps,
  type CreateReservationInput,
  type GuestParticulars,
  type GuestRegistrationPort,
  type GuestReportOutcome,
  addStayGuest,
  checkInGuest,
  checkOutGuest,
  createReservation,
  listStayGuests,
  readStaysToRegister,
  removeStayGuest,
  reportStatusOf,
  retryGuestReports,
  updateStayGuest,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  type Hotel,
  type TestClock,
  accommodationDeps,
  asA,
  day,
  hotel,
  must,
  testClock,
} from './helpers/hotel.js';
import { cleanupAccommodationTestData, ensureTestTenants } from './helpers/test-tenants.js';

/**
 * Reporting a stay's guests (docs/modules/accommodation.md, "Reporting
 * guests"; ADR 0027, decision 6), against a real database. The port is
 * a register written here, which records what it is sent and answers as
 * a test asks; the simulator is tested in
 * src/domain/guest-registration.test.ts.
 */

let userDb: Database;
let superuserDb: Database;
let clock: TestClock;
let h: Hotel;

/** What the register was sent, and what it answers next. */
let sent: string[];
let answer: GuestReportOutcome | 'throw';
const register: GuestRegistrationPort = {
  mode: 'simulated',
  async reportArrival(report) {
    sent.push(`arrival ${report.guest.givenName}`);
    if (answer === 'throw') throw new Error('connection reset');
    return answer;
  },
  async reportDeparture(report) {
    sent.push(`departure ${report.reportId}`);
    if (answer === 'throw') throw new Error('connection reset');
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
const at = (iso: string) => {
  clock.now = new Date(iso);
};
const inA = <T>(fn: (tx: TenantTx) => Promise<T>) => asA(() => withTenantTx(userDb, fn));

async function booked(overrides: Partial<CreateReservationInput> = {}): Promise<RoomReservationId> {
  const made = await asA(() =>
    createReservation(userDb, deps(), {
      businessUnitId: h.hotel,
      clientRequestId: randomUUID(),
      guestName: 'Ana Kovač',
      adults: 2,
      roomTypeId: h.double,
      arrival: day('2026-12-10'),
      departure: day('2026-12-12'),
      ratePlanId: h.flexible,
      ...overrides,
    }),
  );
  return must('reservation', made).reservation.id;
}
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
const checkIn = (id: RoomReservationId) =>
  asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id }));
const checkOut = (id: RoomReservationId) =>
  asA(() => checkOutGuest(userDb, deps(), { businessUnitId: h.hotel, id }));
const retry = (reservationId: RoomReservationId) =>
  asA(() => retryGuestReports(userDb, deps(), { businessUnitId: h.hotel, reservationId }));

/** Each guest's name, the state of their two reports, and their document number. */
async function reports(reservationId: RoomReservationId) {
  const stay = await inA((tx) => listStayGuests(tx, h.hotel, reservationId));
  if (stay === null) throw new Error('no such stay');
  return stay.guests.map((guest) => {
    const status = reportStatusOf(guest, stay);
    return [guest.givenName, status.arrival, status.departure, guest.documentNumber];
  });
}

describe('reporting a stay’s guests', () => {
  it('reports nobody before check-in, everybody at check-in, and anyone entered afterwards', async () => {
    const stay = await booked();
    must('Ana', await enter(stay, 'Ana', 'P1'));
    expect(sent).toEqual([]);
    expect(await reports(stay)).toEqual([['Ana', 'not-due', 'not-due', 'P1']]);

    must('check-in', await checkIn(stay));
    expect(sent).toEqual(['arrival Ana']);

    const ivan = must('Ivan', await enter(stay, 'Ivan', 'P2'));
    expect(sent).toEqual(['arrival Ana', 'arrival Ivan']);
    // The answer to entering a guest already says they were reported.
    expect(
      ivan.guests.map((guest) => [
        guest.givenName,
        guest.registrationMode,
        guest.arrivalReportAttempts,
      ]),
    ).toEqual([
      ['Ana', 'simulated', 1],
      ['Ivan', 'simulated', 1],
    ]);
    expect(await reports(stay)).toEqual([
      ['Ana', 'accepted', 'not-due', 'P1'],
      ['Ivan', 'accepted', 'not-due', 'P2'],
    ]);
  });

  it('reports the departures at check-out and erases the document numbers', async () => {
    const stay = await booked();
    must('Ana', await enter(stay, 'Ana', 'P1'));
    must('check-in', await checkIn(stay));
    at('2026-12-12T08:00:00Z');

    must('check-out', await checkOut(stay));

    expect(sent.filter((line) => line.startsWith('departure'))).toHaveLength(1);
    expect(await reports(stay)).toEqual([['Ana', 'accepted', 'accepted', null]]);
    const [ana] = (await inA((tx) => listStayGuests(tx, h.hotel, stay)))?.guests ?? [];
    expect(ana?.documentErasedAt).toBeInstanceOf(Date);
  });

  it('never refuses a check-in or a check-out: a report that fails stays pending, with the reason', async () => {
    const stay = await booked();
    must('Ana', await enter(stay, 'Ana', 'P1'));
    answer = { kind: 'rejected', reason: 'The register says no.' };

    expect(isOk(await checkIn(stay))).toBe(true);
    answer = 'throw';
    must('Ivan', await enter(stay, 'Ivan', 'P2'));

    const stayGuests = (await inA((tx) => listStayGuests(tx, h.hotel, stay)))?.guests ?? [];
    expect(
      stayGuests.map((guest) => [
        guest.givenName,
        guest.arrivalReportAttempts,
        guest.arrivalReportError,
      ]),
    ).toEqual([
      // Entering Ivan sent everything still pending: Ana a second time.
      ['Ana', 2, 'The register could not be reached.'],
      ['Ivan', 1, 'The register could not be reached.'],
    ]);
    expect(await reports(stay)).toEqual([
      ['Ana', 'pending', 'not-due', 'P1'],
      ['Ivan', 'pending', 'not-due', 'P2'],
    ]);

    // Sent again from the screen, once the register answers.
    answer = { kind: 'accepted' };
    expect(await retry(stay)).toEqual({ accepted: 2, pending: 0 });
    expect(await reports(stay)).toEqual([
      ['Ana', 'accepted', 'not-due', 'P1'],
      ['Ivan', 'accepted', 'not-due', 'P2'],
    ]);
  });

  it('sends the departure as soon as an arrival is accepted on a stay that has already ended', async () => {
    const stay = await booked();
    must('Ana', await enter(stay, 'Ana', 'P1'));
    answer = { kind: 'unavailable', reason: 'Down for maintenance.' };
    must('check-in', await checkIn(stay));
    at('2026-12-12T08:00:00Z');
    must('check-out', await checkOut(stay));
    expect(await reports(stay)).toEqual([['Ana', 'pending', 'not-due', 'P1']]);

    answer = { kind: 'accepted' };
    expect(await retry(stay)).toEqual({ accepted: 2, pending: 0 });

    expect(await reports(stay)).toEqual([['Ana', 'accepted', 'accepted', null]]);
  });

  it('sends a corrected guest again, and does not reopen a report that is closed', async () => {
    const stay = await booked();
    const entered = must('Ana', await enter(stay, 'Ana', 'P1'));
    const anaId = entered.guests[0]?.id;
    if (anaId === undefined) throw new Error('no guest');
    must('check-in', await checkIn(stay));
    sent = [];

    const corrected = await asA(() =>
      updateStayGuest(userDb, deps(), {
        businessUnitId: h.hotel,
        reservationId: stay,
        guestId: anaId,
        fields: { givenName: 'Anna' },
      }),
    );

    expect(isOk(corrected)).toBe(true);
    expect(sent).toEqual(['arrival Anna']);
    expect(await reports(stay)).toEqual([['Anna', 'accepted', 'not-due', 'P1']]);

    at('2026-12-12T08:00:00Z');
    must('check-out', await checkOut(stay));
    sent = [];
    const late = await asA(() =>
      updateStayGuest(userDb, deps(), {
        businessUnitId: h.hotel,
        reservationId: stay,
        guestId: anaId,
        fields: { surname: 'Horvat' },
      }),
    );
    expect(isOk(late)).toBe(true);
    expect(sent).toEqual([]);
    expect(await reports(stay)).toEqual([['Anna', 'accepted', 'accepted', null]]);
  });

  it('keeps a guest who was reported from being taken off', async () => {
    const stay = await booked();
    const entered = must('Ana', await enter(stay, 'Ana', 'P1'));
    const anaId = entered.guests[0]?.id;
    if (anaId === undefined) throw new Error('no guest');
    must('check-in', await checkIn(stay));

    const r = await asA(() =>
      removeStayGuest(userDb, deps(), {
        businessUnitId: h.hotel,
        reservationId: stay,
        guestId: anaId,
      }),
    );

    expect(isErr(r) && r.error).toEqual({ kind: 'GuestAlreadyReported', id: anaId });
  });

  it('lists a stay as to register while a report is pending, though every guest is entered', async () => {
    const stay = await booked({ adults: 1 });
    must('Ana', await enter(stay, 'Ana', 'P1'));
    answer = { kind: 'unavailable', reason: 'Down.' };
    must('check-in', await checkIn(stay));

    const listed = async () =>
      ((await inA((tx) => readStaysToRegister(tx, deps(), h.hotel))) ?? []).map((s) => [
        s.missing,
        s.pendingReports,
      ]);
    expect(await listed()).toEqual([[0, 1]]);

    answer = { kind: 'accepted' };
    await retry(stay);
    expect(await listed()).toEqual([]);

    // After check-out the departure is pending until it is accepted.
    answer = { kind: 'unavailable', reason: 'Down.' };
    at('2026-12-12T08:00:00Z');
    must('check-out', await checkOut(stay));
    expect(await listed()).toEqual([[0, 1]]);
  });
});
