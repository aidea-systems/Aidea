import { randomUUID } from 'node:crypto';
import { type Money, add, isOk, parseBasisPoints, splitTaxInclusive } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CreateReservationInput,
  checkInGuest,
  checkOutGuest,
  createReservation,
  readHotelToday,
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
 * The hotel's day for its Today screen (docs/modules/accommodation.md,
 * "The hotel's day"), against a real database. How a night's revenue is
 * worked out is tested in src/domain/night-figures.test.ts.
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
  // Ten in the morning in Zagreb on Wednesday 9 December 2026.
  clock = testClock('2026-12-09T09:00:00Z');
  h = await hotel(userDb, clock);
});

afterAll(async () => {
  await cleanupAccommodationTestData(superuserDb);
});

const deps = () => accommodationDeps(clock);
const read = async () => {
  const today = await asA(() => withTenantTx(userDb, (tx) => readHotelToday(tx, deps(), h.hotel)));
  if (today === null) throw new Error('no day');
  return today;
};
const book = async (overrides: Partial<CreateReservationInput>) =>
  must(
    'reservation',
    await asA(() =>
      createReservation(userDb, deps(), {
        businessUnitId: h.hotel,
        clientRequestId: randomUUID(),
        guestName: 'Gost',
        adults: 2,
        roomTypeId: h.double,
        arrival: day('2026-12-09'),
        departure: day('2026-12-11'),
        ratePlanId: h.flexible,
        ...overrides,
      }),
    ),
  ).reservation;
/** The prices with 13 % VAT taken out once, as the hotel's bill settings say. */
const net = (...prices: Money[]) => {
  const [first, ...rest] = prices;
  if (first === undefined) throw new Error('no prices');
  const total = rest.reduce((sum, price) => {
    const next = add(sum, price);
    if (!isOk(next)) throw new Error('currency');
    return next.value;
  }, first);
  const rate = (value: number) => {
    const parsed = parseBasisPoints(value);
    if (!isOk(parsed)) throw new Error('rate');
    return parsed.value;
  };
  return splitTaxInclusive(total, { vatRateBp: rate(1300), consumptionTaxRateBp: rate(0) }).net;
};

describe('readHotelToday', () => {
  it('counts tonight from the books and last night from the stays, without VAT, and follows the day at the desk', async () => {
    await billSetup(userDb, clock, h);
    const staying = await book({ roomId: h.room101 });
    must(
      'check-in',
      await asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id: staying.id })),
    );

    // The next morning: one guest stayed the night, another is due today.
    clock.now = new Date('2026-12-10T09:00:00Z');
    const due = await book({
      roomId: h.room102,
      arrival: day('2026-12-10'),
      departure: day('2026-12-12'),
      adults: 1,
    });

    const morning = await read();
    expect(morning.today).toEqual(day('2026-12-10'));
    expect(morning.tonight).toEqual({
      roomsSold: 2,
      available: 3,
      roomRevenue: net(staying.rate, due.rate),
    });
    expect(morning.lastNight).toEqual({
      roomsSold: 1,
      available: 3,
      roomRevenue: net(staying.rate),
    });
    expect(morning.arrivals).toEqual({ arrived: 0, expected: 1 });
    expect(morning.departures).toEqual({ departed: 0, due: 0 });
    expect(morning.inHouse).toEqual({ guests: 2, rooms: 1 });
    expect(morning.roomsByStatus).toEqual([
      { status: 'occupied', count: 1 },
      { status: 'inspected', count: 0 },
      { status: 'clean', count: 2 },
      { status: 'dirty', count: 0 },
      { status: 'out-of-order', count: 0 },
    ]);
    expect(morning.housekeeping).toMatchObject({ total: 0, priority: 0 });

    // The arrival comes; the guest of last night leaves a night early, without a bill to pay.
    must(
      'check-in',
      await asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id: due.id })),
    );
    must(
      'check-out',
      await asA(() =>
        checkOutGuest(userDb, deps(), {
          businessUnitId: h.hotel,
          id: staying.id,
          unpaidReason: 'Company pays',
        }),
      ),
    );
    const noon = await read();
    expect(noon.arrivals).toEqual({ arrived: 1, expected: 0 });
    expect(noon.departures).toEqual({ departed: 1, due: 0 });
    expect(noon.tonight).toEqual({ roomsSold: 1, available: 3, roomRevenue: net(due.rate) });
    // Last night stands as it was stayed.
    expect(noon.lastNight.roomsSold).toBe(1);
    expect(noon.housekeeping).toMatchObject({ pending: 1, total: 1 });

    expect(
      await asB(() => withTenantTx(userDb, (tx) => readHotelToday(tx, deps(), h.hotel))),
    ).toBeNull();
  });

  it('has the counts and no revenue for a hotel without bill settings', async () => {
    await book({ roomId: h.room101 });
    const today = await read();
    expect(today.tonight).toEqual({ roomsSold: 1, available: 3, roomRevenue: null });
  });
});
