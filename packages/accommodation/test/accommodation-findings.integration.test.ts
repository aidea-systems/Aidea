import { randomUUID } from 'node:crypto';
import type { RoomReservationId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type AccommodationDeps,
  type CreateReservationInput,
  type GuestRegistrationPort,
  addStayGuest,
  checkInGuest,
  checkOutGuest,
  createReservation,
  readAccommodationFindings,
  setRoomOutOfOrder,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  type Hotel,
  type TestClock,
  accommodationDeps,
  asA,
  asB,
  billSetup,
  day,
  hotel,
  must,
  testClock,
} from './helpers/hotel.js';
import { cleanupAccommodationTestData, ensureTestTenants } from './helpers/test-tenants.js';

/**
 * What of a hotel needs attention (docs/modules/accommodation.md,
 * "Findings"), against a real database.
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
  // Ten in the morning in Zagreb on Thursday 10 December 2026.
  clock = testClock('2026-12-10T09:00:00Z');
  h = await hotel(userDb, clock);
});

afterAll(async () => {
  await cleanupAccommodationTestData(superuserDb);
});

const deps = (): AccommodationDeps => accommodationDeps(clock);
const findings = async (with_: AccommodationDeps = deps()) => {
  const read = await asA(() =>
    withTenantTx(userDb, (tx) => readAccommodationFindings(tx, with_, h.hotel)),
  );
  if (read === null) throw new Error('no findings');
  return read;
};
const book = async (overrides: Partial<CreateReservationInput>) =>
  must(
    'reservation',
    await asA(() =>
      createReservation(userDb, deps(), {
        businessUnitId: h.hotel,
        clientRequestId: randomUUID(),
        guestName: 'Gost Gostić',
        adults: 1,
        roomTypeId: h.double,
        arrival: day('2026-12-10'),
        departure: day('2026-12-12'),
        ratePlanId: h.flexible,
        ...overrides,
      }),
    ),
  ).reservation.id;
const checkIn = async (id: RoomReservationId, with_: AccommodationDeps = deps()) =>
  must('check-in', await asA(() => checkInGuest(userDb, with_, { businessUnitId: h.hotel, id })));

describe('readAccommodationFindings', () => {
  it('finds nothing at a hotel that is in order', async () => {
    expect(await findings()).toEqual({
      guestsNotRegistered: null,
      staysLeftUnpaid: null,
      arrivalsOverdue: null,
      roomsOutOfOrder: [],
    });
  });

  it('finds a stay not registered a day after check-in, an overdue arrival, a room out of order and a stay left unpaid', async () => {
    await billSetup(userDb, clock, h);
    const staying = await book({ roomId: h.room101 });
    await checkIn(staying);
    const leaving = await book({ roomId: h.room102, departure: day('2026-12-11') });
    await checkIn(leaving);
    // Due today, and not here yet: that is no finding today.
    await book({ roomTypeId: h.family, departure: day('2026-12-13') });
    expect((await findings()).arrivalsOverdue).toBeNull();
    // A stay checked in an hour ago without guests entered is not late yet.
    expect((await findings()).guestsNotRegistered).toBeNull();

    // The next day.
    clock.now = new Date('2026-12-11T10:00:00Z');
    must(
      'leave without paying',
      await asA(() =>
        checkOutGuest(userDb, deps(), {
          businessUnitId: h.hotel,
          id: leaving,
          unpaidReason: 'Company pays',
        }),
      ),
    );
    // The room the guest left is taken out of order: nobody is booked into it.
    must(
      'out of order',
      await asA(() =>
        setRoomOutOfOrder(userDb, deps(), {
          businessUnitId: h.hotel,
          roomId: h.room102,
          reason: 'Leaking pipe',
        }),
      ),
    );

    const found = await findings();
    expect(found.guestsNotRegistered).toEqual({
      stays: 2,
      refusedReports: 0,
      since: new Date('2026-12-10T09:00:00Z'),
    });
    expect(found.arrivalsOverdue).toEqual({ reservations: 1, earliestArrival: day('2026-12-10') });
    expect(found.roomsOutOfOrder).toEqual([
      {
        roomId: h.room102,
        number: '102',
        since: new Date('2026-12-11T10:00:00Z'),
        reason: 'Leaking pipe',
      },
    ]);
    expect(found.staysLeftUnpaid).toEqual({ stays: 1, since: new Date('2026-12-11T10:00:00Z') });
    // No guest's name anywhere in it.
    expect(JSON.stringify(found)).not.toContain('Gost');

    expect(
      await asB(() => withTenantTx(userDb, (tx) => readAccommodationFindings(tx, deps(), h.hotel))),
    ).toBeNull();
  });

  it('finds a stay whose report the register refused, at once', async () => {
    const refusing: GuestRegistrationPort = {
      mode: 'simulated',
      reportArrival: async () => ({ kind: 'rejected', reason: 'The register says no.' }),
      reportDeparture: async () => ({ kind: 'rejected', reason: 'The register says no.' }),
    };
    const withRefusals = { ...deps(), guestRegistration: refusing };
    const id = await book({ roomId: h.room101 });
    await checkIn(id, withRefusals);
    must(
      'guest',
      await asA(() =>
        addStayGuest(userDb, withRefusals, {
          businessUnitId: h.hotel,
          reservationId: id,
          particulars: {
            givenName: 'Ana',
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
            documentNumber: 'P1234567',
            taxExemption: null,
          },
        }),
      ),
    );
    expect((await findings()).guestsNotRegistered).toEqual({
      stays: 1,
      refusedReports: 1,
      since: new Date('2026-12-10T09:00:00Z'),
    });
  });
});
