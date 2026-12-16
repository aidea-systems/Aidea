import { randomUUID } from 'node:crypto';
import { type ArticleId, isOk, money, unsafeBusinessUnitId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type IssuedReceipt,
  type TillDeps,
  cancelReceipt,
  issueReceipt,
  readSalesOverTime,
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
 * Sales over time, against the real database: a venue's receipts added
 * up per business date and local clock hour over a range. The rules
 * under test are docs/modules/till.md, "Sales over time".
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

const read = (from: string, to: string) =>
  asA(() =>
    withTenantTx(userDb, (tx) =>
      readSalesOverTime(tx, deps, v.cafe, { from: day(from), to: day(to) }),
    ),
  );

/** Three sales on the 1st; the beer of the evening is cancelled the next morning. */
async function twoDays() {
  at('2026-12-01T08:10:00.000Z');
  const espressos = await sold([[v.espresso, 2]]);
  at('2026-12-01T13:02:00.000Z');
  const sandwich = await sold([[v.sandwich, 1]]);
  at('2026-12-01T19:15:00.000Z');
  const beer = await sold([[v.beer, 1]]);
  // A staff session does not last the night.
  at('2026-12-02T08:00:00.000Z');
  token = await logIn(userDb, asA, clock, v.cafe, v.waiter);
  await cancelled(beer);
  return { espressos, sandwich, beer };
}

describe('sales over time', () => {
  it('adds the receipts up per business date and local hour, a cancellation on its own day', async () => {
    const { espressos, sandwich, beer } = await twoDays();
    const net = (receipt: IssuedReceipt) => receipt.receipt.totalNet.amount;

    const sales = await read('2026-12-01', '2026-12-02');

    expect(sales?.dayStartHour).toBe(0);
    expect(sales?.days).toEqual([
      {
        businessDate: day('2026-12-01'),
        currency: 'EUR',
        sales: eur(net(espressos) + net(sandwich) + net(beer)),
        transactions: 3,
        items: 4,
      },
      // The beer's cancellation, made the next morning, counts there.
      {
        businessDate: day('2026-12-02'),
        currency: 'EUR',
        sales: eur(-net(beer)),
        transactions: -1,
        items: -1,
      },
    ]);
    expect(sales?.hours).toEqual([
      {
        businessDate: day('2026-12-01'),
        hour: 9,
        currency: 'EUR',
        sales: eur(net(espressos)),
        transactions: 1,
        items: 2,
      },
      {
        businessDate: day('2026-12-01'),
        hour: 14,
        currency: 'EUR',
        sales: eur(net(sandwich)),
        transactions: 1,
        items: 1,
      },
      {
        businessDate: day('2026-12-01'),
        hour: 20,
        currency: 'EUR',
        sales: eur(net(beer)),
        transactions: 1,
        items: 1,
      },
      {
        businessDate: day('2026-12-02'),
        hour: 9,
        currency: 'EUR',
        sales: eur(-net(beer)),
        transactions: -1,
        items: -1,
      },
    ]);
  });

  it('keeps to the range, both ends included', async () => {
    const { espressos, sandwich, beer } = await twoDays();

    const first = await read('2026-12-01', '2026-12-01');
    expect(first?.days.map((entry) => entry.businessDate)).toEqual([day('2026-12-01')]);
    expect(first?.days[0]?.sales).toEqual(
      eur(
        espressos.receipt.totalNet.amount +
          sandwich.receipt.totalNet.amount +
          beer.receipt.totalNet.amount,
      ),
    );

    const later = await read('2026-12-03', '2026-12-09');
    expect(later).toEqual({ dayStartHour: 0, days: [], hours: [] });
  });

  it('is nothing for a unit of another tenant, or one that does not exist', async () => {
    await twoDays();

    const other = await asB(() =>
      withTenantTx(userDb, (tx) =>
        readSalesOverTime(tx, deps, v.cafe, { from: day('2026-12-01'), to: day('2026-12-02') }),
      ),
    );
    expect(other).toBeNull();

    const unknown = await asA(() =>
      withTenantTx(userDb, (tx) =>
        readSalesOverTime(tx, deps, unsafeBusinessUnitId(UNKNOWN_ID), {
          from: day('2026-12-01'),
          to: day('2026-12-02'),
        }),
      ),
    );
    expect(unknown).toBeNull();
  });
});
