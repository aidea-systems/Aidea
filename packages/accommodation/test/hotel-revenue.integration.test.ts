import { randomUUID } from 'node:crypto';
import { type Money, isOk, multiply, parseBasisPoints, splitTaxInclusive } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CreateReservationInput,
  checkInGuest,
  checkOutGuest,
  createReservation,
  readHotelRevenue,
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
 * The hotel's revenue (docs/modules/accommodation.md, "The hotel's
 * revenue"), against a real database. How it is counted is tested in
 * src/domain/hotel-revenue.test.ts.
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
  // Monday 7 December 2026, ten in the morning in Zagreb.
  clock = testClock('2026-12-07T09:00:00Z');
  h = await hotel(userDb, clock);
});

afterAll(async () => {
  await cleanupAccommodationTestData(superuserDb);
});

const deps = () => accommodationDeps(clock);
const book = async (overrides: Partial<CreateReservationInput>) =>
  must(
    'reservation',
    await asA(() =>
      createReservation(userDb, deps(), {
        businessUnitId: h.hotel,
        clientRequestId: randomUUID(),
        guestName: 'Gost',
        adults: 1,
        roomTypeId: h.double,
        arrival: day('2026-12-08'),
        departure: day('2026-12-10'),
        ratePlanId: h.flexible,
        channel: 'Phone and email',
        ...overrides,
      }),
    ),
  ).reservation;
const net = (gross: Money) => {
  const rate = (value: number) => {
    const parsed = parseBasisPoints(value);
    if (!isOk(parsed)) throw new Error('rate');
    return parsed.value;
  };
  return splitTaxInclusive(gross, { vatRateBp: rate(1300), consumptionTaxRateBp: rate(0) }).net;
};

describe('readHotelRevenue', () => {
  it('counts the nights stayed in the period, the books ahead and the channel, and shows another tenant nothing', async () => {
    await billSetup(userDb, clock, h);
    const stayed = await book({ roomId: h.room101 });
    // Tuesday: the guest arrives, and leaves on Thursday after two nights.
    clock.now = new Date('2026-12-08T14:00:00Z');
    must(
      'check-in',
      await asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id: stayed.id })),
    );
    clock.now = new Date('2026-12-10T09:00:00Z');
    must(
      'check-out',
      await asA(() =>
        checkOutGuest(userDb, deps(), {
          businessUnitId: h.hotel,
          id: stayed.id,
          unpaidReason: 'Company pays',
        }),
      ),
    );
    // Friday: a booking for next week.
    clock.now = new Date('2026-12-11T09:00:00Z');
    await book({
      roomId: h.room102,
      arrival: day('2026-12-15'),
      departure: day('2026-12-17'),
      channel: 'Direct website',
    });

    const report = await asA(() =>
      withTenantTx(userDb, (tx) => readHotelRevenue(tx, deps(), h.hotel, 7)),
    );
    if (report === null) throw new Error('no report');
    expect(report.period).toMatchObject({ from: day('2026-12-04'), to: day('2026-12-10') });
    // The 8th and the 9th, out of three rooms for seven nights; split per night, then added up.
    expect(report.current).toEqual({
      roomsSold: 2,
      available: 21,
      roomRevenue: multiply(net(stayed.rate), 2n),
    });
    expect(report.channels).toEqual([
      {
        channel: 'Phone and email',
        due: 1,
        lost: 0,
        stays: 1,
        roomNights: 2,
        roomRevenue: net(multiply(stayed.rate, 2n)),
      },
    ]);
    // This week (from Monday the 7th): the two nights stayed. Next week: the two booked, both made today.
    expect(report.pace[0]).toMatchObject({ onBooks: 2, capacity: 21 });
    expect(report.pace[1]).toMatchObject({ weekStart: day('2026-12-14'), onBooks: 2, pickup: 2 });
    expect(report.plans.map((plan) => plan.id)).toContain(h.flexible);

    expect(
      await asB(() => withTenantTx(userDb, (tx) => readHotelRevenue(tx, deps(), h.hotel, 7))),
    ).toBeNull();
  });
});
