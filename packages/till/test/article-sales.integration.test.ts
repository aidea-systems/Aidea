import { randomUUID } from 'node:crypto';
import { type ArticleId, isOk, money, unsafeBusinessUnitId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type IssuedReceipt,
  type TillDeps,
  cancelReceipt,
  issueReceipt,
  readArticleSales,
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
 * Sales by article, against the real database: what each article's
 * receipt lines add up to over a range of business days. The rules
 * under test are docs/modules/till.md, "Sales by article".
 */

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;
let clock: TestClock;
let deps: TillDeps;
let v: Venue;

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
});

afterAll(async () => {
  await cleanupTillTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupTillTestData(superuserDb);
  // 09:00 in Zagreb on Tuesday 8 December 2026.
  clock = testClock('2026-12-08T08:00:00.000Z');
  deps = tillDeps(clock);
  v = await venue(userDb, clock);
});

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const eur = (cents: bigint) => money(cents, 'EUR');

async function sold(lines: ReadonlyArray<readonly [ArticleId, number]>): Promise<IssuedReceipt> {
  const r = await asA(() =>
    issueReceipt(userDb, deps, {
      businessUnitId: v.cafe,
      staffSessionToken: v.token,
      tillRegisterId: v.register.id,
      paymentMethod: 'cash',
      clientRequestId: randomUUID(),
      lines: lines.map(([articleId, quantity]) => ({ articleId, quantity })),
    }),
  );
  if (!isOk(r)) throw new Error(`expected a receipt, got ${JSON.stringify(r.error)}`);
  return r.value;
}

const read = (from: string, to: string) =>
  asA(() =>
    withTenantTx(userDb, (tx) => readArticleSales(tx, v.cafe, { from: day(from), to: day(to) })),
  );

describe('sales by article', () => {
  it('adds up pieces and sales without tax per article, most sold first', async () => {
    await sold([
      [v.espresso, 2],
      [v.sandwich, 1],
    ]);
    await sold([[v.espresso, 3]]);
    await sold([[v.beer, 1]]);

    const sales = await read('2026-12-08', '2026-12-08');

    // Five espressos at 1.80 are 9.00: VAT 900 × 2500 / 12800 = 175.8 → 176,
    // consumption tax 21.1 → 21. A sandwich at 4.20: VAT 420 × 1300 / 11300 = 48.3 → 48.
    // A beer at 3.50: VAT 68.4 → 68, consumption tax 8.2 → 8.
    expect(sales).toEqual([
      { articleId: v.espresso, currency: 'EUR', quantity: 5, sales: eur(900n - 176n - 21n) },
      ...[
        { articleId: v.beer, currency: 'EUR', quantity: 1, sales: eur(350n - 68n - 8n) },
        { articleId: v.sandwich, currency: 'EUR', quantity: 1, sales: eur(420n - 48n) },
      ].sort((a, b) => a.articleId.localeCompare(b.articleId)),
    ]);
  });

  it('takes a cancelled receipt back off, on the day it is cancelled', async () => {
    const mistake = await sold([[v.beer, 2]]);
    await sold([[v.espresso, 1]]);
    // The next day the beers are cancelled.
    clock.now = new Date('2026-12-09T08:00:00.000Z');
    const nextDay = await logIn(userDb, asA, clock, v.cafe, v.waiter);
    const cancelled = await asA(() =>
      cancelReceipt(userDb, deps, {
        businessUnitId: v.cafe,
        staffSessionToken: nextDay,
        receiptId: mistake.receipt.id,
        reason: 'rung up by mistake',
        clientRequestId: randomUUID(),
      }),
    );
    expect(isOk(cancelled)).toBe(true);

    const beerOn = async (from: string, to: string) =>
      (await read(from, to)).find((s) => s.articleId === v.beer);

    expect((await beerOn('2026-12-08', '2026-12-08'))?.quantity).toBe(2);
    expect(await beerOn('2026-12-09', '2026-12-09')).toMatchObject({
      quantity: -2,
      sales: eur(-(700n - 137n - 16n)),
    });
    // Over both days the beers were never sold; the espresso was.
    const both = await read('2026-12-08', '2026-12-09');
    expect(both.find((s) => s.articleId === v.beer)).toMatchObject({
      quantity: 0,
      sales: eur(0n),
    });
    expect(both.find((s) => s.articleId === v.espresso)?.quantity).toBe(1);
  });

  it('counts only the business days asked for, both ends included', async () => {
    await sold([[v.espresso, 1]]);
    expect(await read('2026-12-01', '2026-12-07')).toEqual([]);
    expect(await read('2026-12-09', '2026-12-31')).toEqual([]);
    expect(await read('2026-12-01', '2026-12-08')).toHaveLength(1);
    expect(await read('2026-12-08', '2026-12-31')).toHaveLength(1);
  });

  it('is empty for another tenant and for a unit that does not exist', async () => {
    await sold([[v.espresso, 1]]);
    const range = { from: day('2026-12-08'), to: day('2026-12-08') };

    const other = await asB(() =>
      withTenantTx(userDb, (tx) => readArticleSales(tx, v.cafe, range)),
    );
    expect(other).toEqual([]);
    const unknown = await asA(() =>
      withTenantTx(userDb, (tx) => readArticleSales(tx, unsafeBusinessUnitId(UNKNOWN_ID), range)),
    );
    expect(unknown).toEqual([]);
  });
});
