import { randomUUID } from 'node:crypto';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CreateReservationInput,
  type ReservationCursor,
  changeReservationStatus,
  checkInGuest,
  checkOutGuest,
  createReservation,
  formatReservationCode,
  searchReservations,
} from '../src/index.js';
import { GUEST_NAME_FOLD } from '../src/infrastructure/repositories/reservation-repository.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  type Hotel,
  type TestClock,
  accommodationDeps,
  asA,
  asB,
  businessUnit,
  day,
  hotel,
  must,
  testClock,
} from './helpers/hotel.js';
import { cleanupAccommodationTestData, ensureTestTenants } from './helpers/test-tenants.js';

/**
 * Finding any stay (docs/modules/accommodation.md, "What can be read"),
 * against a real database: by the guest's name whatever the dates or
 * the status, by the reservation's number, by the room, paged, and kept
 * to its venue and tenant.
 *
 * The hotel has two doubles (101, 102) and one family room (201). It is
 * ten in the morning in Zagreb on 10 December 2026. Five stays:
 *
 *   Željka Šarić   102   1 to 3 October      checked out
 *   Ana Anić       101   10 to 12 December   booked
 *   Borna Babić    102   10 to 12 December   cancelled
 *   Ana Marić      101   14 to 16 December   booked
 *   Đuro Čačić     201   1 to 5 July 2027    booked
 */

let userDb: Database;
let superuserDb: Database;
let clock: TestClock;
let h: Hotel;
let numberOfAnic: number;

beforeAll(async () => {
  const clients = getTestDbClients();
  userDb = clients.userDb;
  superuserDb = clients.superuserDb;
  await ensureTestTenants(clients.serviceDb);
});

beforeEach(async () => {
  await cleanupAccommodationTestData(superuserDb);
  clock = testClock('2026-10-01T09:00:00Z');
  h = await hotel(userDb, clock);

  const gone = await booked('Željka Šarić', {
    roomId: h.room102,
    arrival: day('2026-10-01'),
    departure: day('2026-10-03'),
  });
  must(
    'check-in',
    await asA(() => checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id: gone.id })),
  );
  clock.now = new Date('2026-10-03T08:00:00Z');
  must(
    'check-out',
    await asA(() => checkOutGuest(userDb, deps(), { businessUnitId: h.hotel, id: gone.id })),
  );

  clock.now = new Date('2026-12-10T09:00:00Z');
  numberOfAnic = (await booked('Ana Anić', { roomId: h.room101 })).number;
  const cancelled = await booked('Borna Babić', { roomId: h.room102 });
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
  await booked('Ana Marić', {
    roomId: h.room101,
    arrival: day('2026-12-14'),
    departure: day('2026-12-16'),
  });
  await booked('Đuro Čačić', {
    roomTypeId: h.family,
    arrival: day('2027-07-01'),
    departure: day('2027-07-05'),
  });
});

afterAll(async () => {
  await cleanupAccommodationTestData(superuserDb);
});

const deps = () => accommodationDeps(clock);
const inA = <T>(fn: (tx: TenantTx) => Promise<T>) => asA(() => withTenantTx(userDb, fn));

/** Two adults in a double from 10 to 12 December, unless said otherwise. */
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

const page = (search: string, cursor: ReservationCursor | null = null, limit = 50) =>
  inA((tx) => searchReservations(tx, h.hotel, search, cursor, limit));
/** Who a search finds, in the order it gives them. */
const found = async (search: string) =>
  (await page(search)).reservations.map((entry) => entry.reservation.guestName);

describe('finding a stay by the guest’s name', () => {
  it('finds it whatever its dates or status, the newest arrival first', async () => {
    expect(await found('ana')).toEqual(['Ana Marić', 'Ana Anić']);
    // A stay that is over, one that was cancelled, and one for next summer.
    expect(await found('Šarić')).toEqual(['Željka Šarić']);
    expect(await found('Babić')).toEqual(['Borna Babić']);
    expect(await found('Čačić')).toEqual(['Đuro Čačić']);
    // Any part of the name, in any letter case.
    expect(await found('RIĆ')).toEqual(['Ana Marić', 'Željka Šarić']);
    expect(await found('na a')).toEqual(['Ana Anić']);
    expect(await found('zz')).toEqual([]);
  });

  it('reads č, ć, đ, š and ž with or without their marks', async () => {
    expect(await found('anic')).toEqual(['Ana Anić']);
    expect(await found('cacic')).toEqual(['Đuro Čačić']);
    expect(await found('duro')).toEqual(['Đuro Čačić']);
    expect(await found('ĐURO ČAČIĆ')).toEqual(['Đuro Čačić']);
    expect(await found('zeljka saric')).toEqual(['Željka Šarić']);
  });

  it('takes % and _ as themselves, not as "anything"', async () => {
    expect(await found('a_a')).toEqual([]);
    expect(await found('%%')).toEqual([]);
    expect(await found('an%')).toEqual([]);
  });
});

describe('finding a stay by its number or its room', () => {
  it('reads the number as the screens write it', async () => {
    const code = formatReservationCode(numberOfAnic);
    for (const search of [code, code.toLowerCase(), `R${numberOfAnic}`, `00${numberOfAnic}`]) {
      expect([search, await found(search)]).toEqual([search, ['Ana Anić']]);
    }
  });

  it('lists every stay of a room, and finds no room by a part of its number', async () => {
    expect(await found('101')).toEqual(['Ana Marić', 'Ana Anić']);
    expect(await found('102')).toEqual(['Borna Babić', 'Željka Šarić']);
    expect(await found('201')).toEqual(['Đuro Čačić']);
    expect(await found('10')).toEqual([]);
  });
});

describe('a search', () => {
  it('is paged, and the next page starts where the last ended', async () => {
    const first = await page('a', null, 2).catch((error: unknown) => error);
    // One character is the caller’s mistake: the HTTP layer refuses it before it gets here.
    expect(String(first)).toMatch(/not trimmed or not within its bounds/);
    await expect(page(' ana')).rejects.toThrow(/not trimmed or not within its bounds/);
    await expect(page('x'.repeat(101))).rejects.toThrow(/not within its bounds/);
    await expect(page('ana', null, 0)).rejects.toThrow(/limit/);

    // "ić" is in all five names.
    const one = await page('ić', null, 2);
    expect(one.reservations.map((entry) => entry.reservation.guestName)).toEqual([
      'Đuro Čačić',
      'Ana Marić',
    ]);
    expect(one.nextCursor).not.toBeNull();
    const two = await page('ić', one.nextCursor, 2);
    // Two stays arrive on 10 December: the cursor's id decides, and neither is listed twice.
    const three = await page('ić', two.nextCursor, 2);
    const rest = [...two.reservations, ...three.reservations].map(
      (entry) => entry.reservation.guestName,
    );
    expect(rest.toSorted()).toEqual(['Ana Anić', 'Borna Babić', 'Željka Šarić']);
    expect(rest.at(-1)).toBe('Željka Šarić');
    expect(three.nextCursor).toBeNull();
  });

  it('comes with the room, the type and the plan by name', async () => {
    const [entry] = (await page('cacic')).reservations;
    expect(entry).toMatchObject({ roomNumber: '201' });
    expect(entry?.roomTypeName).toBeTruthy();
    expect(entry?.ratePlanName).toBeTruthy();
    expect(entry?.reservation.status).toBe('booked');
  });

  it('is kept to its venue and to its tenant', async () => {
    const other = await businessUnit(userDb, asA, h.company, 'Hotel Drugi');
    expect(
      (await inA((tx) => searchReservations(tx, other, 'ana', null, 50))).reservations,
    ).toEqual([]);
    const asOther = await asB(() =>
      withTenantTx(userDb, (tx) => searchReservations(tx, h.hotel, 'ana', null, 50)),
    );
    expect(asOther.reservations).toEqual([]);
  });

  it('can use the index of migration 0010: the name is folded the same way in both', async () => {
    // The index is built on the letters the repository folds by: the same two lists.
    const [index] = (await superuserDb.execute(sql`
      select indexdef from pg_indexes
      where schemaname = 'app' and indexname = 'room_reservations_guest_name_search_trgm'
    `)) as unknown as { indexdef: string }[];
    expect(index?.indexdef).toContain(
      `translate(lower(guest_name), '${GUEST_NAME_FOLD.marked}'::text, '${GUEST_NAME_FOLD.plain}'::text)`,
    );

    // And with sequential scans off the planner takes it for the expression the query uses.
    const fold = sql.raw(
      `translate(lower(guest_name), '${GUEST_NAME_FOLD.marked}', '${GUEST_NAME_FOLD.plain}')`,
    );
    const plan = await superuserDb.transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      const rows = await tx.execute(
        sql`explain select 1 from app.room_reservations where ${fold} like '%anic%'`,
      );
      return (rows as unknown as Record<string, string>[]).map((row) => Object.values(row)[0]);
    });
    expect(plan.join('\n')).toContain('room_reservations_guest_name_search_trgm');
  });
});
