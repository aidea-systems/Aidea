import { randomUUID } from 'node:crypto';
import type { RoomReservationId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CreateReservationInput,
  checkInGuest,
  checkOutGuest,
  createReservation,
  readRoomNights,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  type Hotel,
  type TestClock,
  accommodationDeps,
  asA,
  asB,
  day,
  hotel,
  must,
  testClock,
} from './helpers/hotel.js';
import { cleanupAccommodationTestData, ensureTestTenants } from './helpers/test-tenants.js';

/**
 * A venue's room nights, stayed and available (docs/modules/
 * accommodation.md, "Room nights"), read from a real database. How the
 * nights are counted is tested in src/domain/room-nights.test.ts.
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
});

afterAll(async () => {
  await cleanupAccommodationTestData(superuserDb);
});

const deps = () => accommodationDeps(clock);
const range = { from: day('2026-12-01'), to: day('2026-12-31') };

async function checkedIn(overrides: Partial<CreateReservationInput>): Promise<RoomReservationId> {
  const made = await asA(() =>
    createReservation(userDb, deps(), {
      businessUnitId: h.hotel,
      clientRequestId: randomUUID(),
      guestName: 'Gost',
      adults: 1,
      roomTypeId: h.double,
      arrival: day('2026-12-10'),
      departure: day('2026-12-13'),
      ratePlanId: h.flexible,
      ...overrides,
    }),
  );
  const { reservation } = must('reservation', made);
  must(
    'check-in',
    await asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id: reservation.id })),
  );
  return reservation.id;
}

describe('readRoomNights', () => {
  it('counts the nights stayed against the rooms there were, per venue, and shows another tenant nothing', async () => {
    const early = await checkedIn({ roomId: h.room101 });
    await checkedIn({ roomId: h.room102, departure: day('2026-12-12') });
    // A booking nobody arrived for is no stay.
    must(
      'booking',
      await asA(() =>
        createReservation(userDb, deps(), {
          businessUnitId: h.hotel,
          clientRequestId: randomUUID(),
          guestName: 'Nitko',
          adults: 1,
          roomTypeId: h.family,
          arrival: day('2026-12-10'),
          departure: day('2026-12-12'),
          ratePlanId: h.flexible,
        }),
      ),
    );
    // The guest in 101 leaves the next morning: one night of the three booked.
    clock.now = new Date('2026-12-11T09:00:00Z');
    must(
      'check-out',
      await asA(() => checkOutGuest(userDb, deps(), { businessUnitId: h.hotel, id: early })),
    );

    const counted = await asA(() =>
      withTenantTx(userDb, (tx) => readRoomNights(tx, deps(), range)),
    );
    // 101: the night of the 10th. 102: the 10th and tonight, the 11th. Three rooms, 31 nights.
    expect(counted.get(h.hotel)).toEqual({ stayed: 3, available: 3 * 31 });
    expect(counted.size).toBe(1);

    const theirs = await asB(() => withTenantTx(userDb, (tx) => readRoomNights(tx, deps(), range)));
    expect(theirs.size).toBe(0);
  });
});
