import { randomUUID } from 'node:crypto';
import { type ArticleId, isOk, money } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type FiscalizationPort,
  type TillDeps,
  closeTillShift,
  issueReceipt,
  readTillFindings,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import { cleanupTillTestData, ensureTestTenants } from './helpers/test-tenants.js';
import {
  type TestClock,
  VENUE_FLOAT,
  type Venue,
  asA,
  asB,
  openShift,
  testClock,
  tillDeps,
  venue,
} from './helpers/venue.js';

/**
 * What of a venue's till needs attention (docs/modules/till.md,
 * "Findings"), against a real database.
 */

let userDb: Database;
let superuserDb: Database;
let clock: TestClock;
let deps: TillDeps;
let v: Venue;

beforeAll(async () => {
  const clients = getTestDbClients();
  userDb = clients.userDb;
  superuserDb = clients.superuserDb;
  await ensureTestTenants(clients.serviceDb);
});

afterAll(async () => {
  await cleanupTillTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupTillTestData(superuserDb);
  // 11:00 in Zagreb on Tuesday 8 December 2026.
  clock = testClock('2026-12-08T10:00:00.000Z');
  deps = tillDeps(clock);
  v = await venue(userDb, clock, { shift: 'none' });
});

const findings = async (as = asA) => {
  const read = await as(() => withTenantTx(userDb, (tx) => readTillFindings(tx, deps, v.cafe)));
  if (read === null) throw new Error('no findings');
  return read;
};
const sell = (articleId: ArticleId, with_: TillDeps = deps) =>
  asA(() =>
    issueReceipt(userDb, with_, {
      businessUnitId: v.cafe,
      staffSessionToken: v.token,
      tillRegisterId: v.register.id,
      paymentMethod: 'cash',
      clientRequestId: randomUUID(),
      lines: [{ articleId, quantity: 1 }],
    }),
  );

describe('readTillFindings', () => {
  it('finds nothing at a till that is in order', async () => {
    await openShift(userDb, asA, clock, v.cafe, v.register.id, v.token, VENUE_FLOAT);
    expect(isOk(await sell(v.espresso))).toBe(true);
    expect(await findings()).toEqual({
      unfiscalized: null,
      shiftsLeftOpen: [],
      cashDifferences: [],
    });
  });

  it('finds receipts not fiscalized, a shift left open from yesterday, and a count that differed', async () => {
    const down: FiscalizationPort = {
      mode: 'simulated',
      async fiscalize() {
        throw new Error('connection refused');
      },
    };
    const first = await openShift(userDb, asA, clock, v.cafe, v.register.id, v.token, VENUE_FLOAT);
    expect(isOk(await sell(v.espresso, { ...deps, fiscalization: down }))).toBe(true);
    clock.now = new Date('2026-12-08T10:05:00.000Z');
    expect(isOk(await sell(v.beer, { ...deps, fiscalization: down }))).toBe(true);
    // Counted 2.00 short of what the drawer should hold.
    const totals = await asA(() =>
      closeTillShift(userDb, deps, {
        businessUnitId: v.cafe,
        staffSessionToken: v.token,
        shiftId: first.id,
        countedCash: 0n,
        note: 'Counted twice',
      }),
    );
    if (!isOk(totals)) throw new Error(JSON.stringify(totals.error));
    const expected = totals.value.shift.closing?.expectedCash.amount ?? 0n;

    // A second shift is opened in the evening and nobody closes it.
    clock.now = new Date('2026-12-08T19:00:00.000Z');
    const second = await openShift(userDb, asA, clock, v.cafe, v.register.id, v.token, VENUE_FLOAT);
    expect((await findings()).shiftsLeftOpen).toEqual([]);

    // The next morning it is a shift left open from yesterday.
    clock.now = new Date('2026-12-09T08:00:00.000Z');
    const found = await findings();
    expect(found.unfiscalized).toEqual({
      count: 2,
      oldestIssuedAt: new Date('2026-12-08T10:00:00.000Z'),
    });
    expect(found.shiftsLeftOpen).toEqual([
      {
        shiftId: second.id,
        register: { name: expect.any(String), code: expect.stringMatching(/^[0-9A-Za-z]+\/\d+$/) },
        openedAt: new Date('2026-12-08T19:00:00.000Z'),
        businessDate: new Date('2026-12-08T00:00:00.000Z'),
      },
    ]);
    expect(found.cashDifferences).toEqual([
      expect.objectContaining({ shiftId: first.id, difference: money(-expected, 'EUR') }),
    ]);

    // A week and more later the difference is history; the open shift and the receipts are not.
    clock.now = new Date('2026-12-16T08:00:00.000Z');
    const later = await findings();
    expect(later.cashDifferences).toEqual([]);
    expect(later.shiftsLeftOpen).toHaveLength(1);
    expect(later.unfiscalized?.count).toBe(2);

    // Another tenant does not find the venue.
    expect(
      await asB(() => withTenantTx(userDb, (tx) => readTillFindings(tx, deps, v.cafe))),
    ).toBeNull();
  });
});
