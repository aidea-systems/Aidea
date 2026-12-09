import { randomUUID } from 'node:crypto';
import { type ArticleId, type Money, add, isOk, money, unsafeBusinessUnitId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type IssuedReceipt,
  type TillDeps,
  cancelReceipt,
  issueReceipt,
  readTradingDay,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import { cleanupTillTestData, ensureTestTenants } from './helpers/test-tenants.js';
import {
  type TestClock,
  UNKNOWN_ID,
  type Venue,
  asA,
  asB,
  logIn,
  testClock,
  tillDeps,
  venue,
} from './helpers/venue.js';

/**
 * The trading day, against the real database: what a venue's receipts
 * of today and of the same weekday a week earlier add up to, by local
 * clock hour. The rules under test are docs/modules/till.md, "The
 * trading day".
 *
 * Zagreb is one hour ahead of UTC in December, so 08:10Z is 09:10 at
 * the venue.
 */

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;
let clock: TestClock;
let deps: TillDeps;
let v: Venue;
let token: string;

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
});

afterAll(async () => {
  await cleanupTillTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupTillTestData(superuserDb);
  // 08:00 in Zagreb on Tuesday 1 December 2026: the day today is compared with.
  clock = testClock('2026-12-01T07:00:00.000Z');
  deps = tillDeps(clock);
  v = await venue(userDb, clock);
  token = v.token;
});

const at = (iso: string) => {
  clock.now = new Date(iso);
};
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const eur = (cents: bigint) => money(cents, 'EUR');
const sum = (...amounts: Money[]): Money =>
  amounts.reduce((total, amount) => {
    const next = add(total, amount);
    if (!isOk(next)) throw new Error('fixture: two currencies');
    return next.value;
  }, eur(0n));
const negative = (amount: Money): Money => money(-amount.amount, amount.currency);

async function sold(lines: ReadonlyArray<readonly [ArticleId, number]>): Promise<IssuedReceipt> {
  const r = await asA(() =>
    issueReceipt(userDb, deps, {
      businessUnitId: v.cafe,
      staffSessionToken: token,
      tillRegisterId: v.register.id,
      paymentMethod: 'cash',
      clientRequestId: randomUUID(),
      lines: lines.map(([articleId, quantity]) => ({ articleId, quantity })),
    }),
  );
  if (!isOk(r)) throw new Error(`expected a receipt, got ${JSON.stringify(r.error)}`);
  return r.value;
}

async function cancelled(receipt: IssuedReceipt): Promise<void> {
  const r = await asA(() =>
    cancelReceipt(userDb, deps, {
      businessUnitId: v.cafe,
      staffSessionToken: token,
      receiptId: receipt.receipt.id,
      reason: 'rung up by mistake',
      clientRequestId: randomUUID(),
    }),
  );
  if (!isOk(r)) throw new Error(`expected a cancellation, got ${JSON.stringify(r.error)}`);
}

const read = () => asA(() => withTenantTx(userDb, (tx) => readTradingDay(tx, deps, v.cafe)));

/** The earlier Tuesday: four sales, two of them before 14:05. */
async function lastTuesday() {
  at('2026-12-01T08:10:00.000Z');
  const morning = await sold([[v.espresso, 2]]);
  at('2026-12-01T13:02:00.000Z');
  const justBefore = await sold([[v.sandwich, 1]]);
  at('2026-12-01T13:30:00.000Z');
  const justAfter = await sold([[v.beer, 1]]);
  at('2026-12-01T19:15:00.000Z');
  const evening = await sold([[v.espresso, 3]]);
  return { morning, justBefore, justAfter, evening };
}

/** A week on, the waiter logs in again: a staff session does not last a week. */
async function nextTuesdayMorning() {
  at('2026-12-08T07:00:00.000Z');
  token = await logIn(userDb, asA, clock, v.cafe, v.waiter);
}

describe('the trading day', () => {
  it('adds up today so far beside the same weekday a week earlier, up to the same time', async () => {
    const then = await lastTuesday();
    await nextTuesdayMorning();
    at('2026-12-08T08:20:00.000Z');
    const first = await sold([[v.espresso, 1]]);
    at('2026-12-08T09:40:00.000Z');
    const mistake = await sold([[v.beer, 2]]);
    at('2026-12-08T10:05:00.000Z');
    await cancelled(mistake);
    at('2026-12-08T13:05:00.000Z');

    const trading = await read();

    expect(trading?.businessDate).toEqual(day('2026-12-08'));
    expect(trading?.comparableDate).toEqual(day('2026-12-01'));
    expect(trading?.asOf).toEqual(new Date('2026-12-08T13:05:00.000Z'));
    expect(trading?.currencies).toHaveLength(1);
    const figures = trading?.currencies[0];
    expect(figures?.currency).toBe('EUR');

    // An espresso at 1.80 with VAT 25 % and consumption tax 3 % is 1.41 without tax.
    expect(first.receipt.totalNet).toEqual(eur(141n));
    // Two sales and one cancellation: one transaction, and the cancelled beers are not items.
    expect(figures?.today).toEqual({ sales: eur(141n), transactions: 1, items: 1 });
    // Up to 14:05 a week ago: the espressos and the sandwich, not the beer of 14:30.
    expect(figures?.comparableSoFar).toEqual({
      sales: sum(then.morning.receipt.totalNet, then.justBefore.receipt.totalNet),
      transactions: 2,
      items: 3,
    });
    expect(figures?.comparableWholeDay).toEqual({
      sales: sum(
        then.morning.receipt.totalNet,
        then.justBefore.receipt.totalNet,
        then.justAfter.receipt.totalNet,
        then.evening.receipt.totalNet,
      ),
      transactions: 4,
      items: 7,
    });
  });

  it('places every receipt in its local clock hour, a cancellation where it was made', async () => {
    const then = await lastTuesday();
    await nextTuesdayMorning();
    at('2026-12-08T08:20:00.000Z');
    const first = await sold([[v.espresso, 1]]);
    at('2026-12-08T09:40:00.000Z');
    const mistake = await sold([[v.beer, 2]]);
    at('2026-12-08T10:05:00.000Z');
    await cancelled(mistake);
    at('2026-12-08T13:05:00.000Z');

    const hours = (await read())?.currencies[0]?.hours ?? [];
    const hour = (n: number) => hours.find((h) => h.hour === n);

    // From the first hour with a figure (09) to the last (20, a week ago).
    expect(hours.map((h) => h.hour)).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(hours.filter((h) => !h.reached).map((h) => h.hour)).toEqual([15, 16, 17, 18, 19, 20]);

    expect(hour(9)?.today).toEqual({ sales: first.receipt.totalNet, transactions: 1, items: 1 });
    expect(hour(9)?.comparable.sales).toEqual(then.morning.receipt.totalNet);
    expect(hour(10)?.today).toEqual({ sales: mistake.receipt.totalNet, transactions: 1, items: 2 });
    expect(hour(11)?.today).toEqual({
      sales: negative(mistake.receipt.totalNet),
      transactions: -1,
      items: -2,
    });
    // The whole hour of a week ago, both sides of 14:05.
    expect(hour(14)?.comparable).toEqual({
      sales: sum(then.justBefore.receipt.totalNet, then.justAfter.receipt.totalNet),
      transactions: 2,
      items: 2,
    });
    expect(hour(20)?.comparable.items).toBe(3);
    expect(hour(12)?.today).toEqual({ sales: eur(0n), transactions: 0, items: 0 });
  });

  it('has no figures for a day without receipts on either side', async () => {
    at('2026-12-08T13:05:00.000Z');
    const trading = await read();
    expect(trading?.businessDate).toEqual(day('2026-12-08'));
    expect(trading?.currencies).toEqual([]);
  });

  it('leaves out every other day', async () => {
    await lastTuesday();
    // Wednesday the 9th is compared with Wednesday the 2nd; Tuesday's sales are neither.
    at('2026-12-09T13:05:00.000Z');
    const trading = await read();
    expect(trading?.businessDate).toEqual(day('2026-12-09'));
    expect(trading?.comparableDate).toEqual(day('2026-12-02'));
    expect(trading?.currencies).toEqual([]);
  });

  it('is nothing for a unit of another tenant, or one that does not exist', async () => {
    await lastTuesday();
    at('2026-12-01T19:30:00.000Z');

    const other = await asB(() => withTenantTx(userDb, (tx) => readTradingDay(tx, deps, v.cafe)));
    expect(other).toBeNull();

    const unknown = await asA(() =>
      withTenantTx(userDb, (tx) => readTradingDay(tx, deps, unsafeBusinessUnitId(UNKNOWN_ID))),
    );
    expect(unknown).toBeNull();

    // And the owner of the receipts sees them.
    expect((await read())?.currencies[0]?.today.transactions).toBe(4);
  });
});
