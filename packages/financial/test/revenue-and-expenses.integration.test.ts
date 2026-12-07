import { type LegalEntityId, isOk, money } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { PostTransactionInput } from '@bi/financial-api';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type RevenueAndExpensesQuery,
  type RevenueAndExpensesRow,
  summarizeRevenueAndExpenses,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  ACTOR_A,
  ACTOR_B,
  type Actor,
  type Ledger,
  OIB_TWO,
  as,
  day,
  postOk,
  reverse,
  setupLedger,
} from './helpers/ledger-fixture.js';
import { cleanupFinancialTestData, ensureTestTenants } from './helpers/test-tenants.js';

const UNIT = 'org.unit_id';

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;
let ledger: Ledger;

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
});

afterAll(async () => {
  await cleanupFinancialTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupFinancialTestData(superuserDb);
  ledger = await setupLedger(userDb);
});

/**
 * A cash sale the way a till posts it: the guest pays `net + tax`, the
 * net goes to revenue and the tax to a liability account. Every leg is
 * tagged with the unit, when one is given.
 */
function sale(
  on: Date,
  net: bigint,
  tax: bigint,
  unit: string | null,
  target: Ledger = ledger,
  currency: 'EUR' | 'USD' = 'EUR',
): PostTransactionInput {
  const tags = unit === null ? {} : { [UNIT]: unit };
  const legs: PostTransactionInput['legs'][number][] = [
    {
      accountId: currency === 'USD' ? target.usdCash : target.cash,
      direction: 'debit',
      amount: money(net + tax, currency),
      tags,
    },
    { accountId: target.revenue, direction: 'credit', amount: money(net, currency), tags },
  ];
  // A sale without tax has no tax leg: a leg of zero is not postable.
  if (tax > 0n) {
    legs.push({ accountId: target.vat, direction: 'credit', amount: money(tax, currency), tags });
  }
  return {
    legalEntityId: target.legalEntityId,
    effectiveDate: on,
    sourceKind: 'adjustment',
    legs,
  };
}

/** A cost paid in cash. */
function cost(on: Date, amount: bigint, unit: string | null): PostTransactionInput {
  const tags = unit === null ? {} : { [UNIT]: unit };
  return {
    legalEntityId: ledger.legalEntityId,
    effectiveDate: on,
    sourceKind: 'adjustment',
    legs: [
      { accountId: ledger.expense, direction: 'debit', amount: money(amount, 'EUR'), tags },
      { accountId: ledger.cash, direction: 'credit', amount: money(amount, 'EUR'), tags },
    ],
  };
}

function summarize(
  query: Partial<RevenueAndExpensesQuery> = {},
  actor: Actor = ACTOR_A,
): Promise<readonly RevenueAndExpensesRow[]> {
  return as(actor, () =>
    withTenantTx(userDb, (tx) =>
      summarizeRevenueAndExpenses(tx, {
        from: day(2026, 1, 1),
        to: day(2026, 12, 31),
        granularity: 'month',
        tagKey: UNIT,
        ...query,
      }),
    ),
  );
}

/** `[tagValue, period, revenue, expenses, currency]` per row, for compact assertions. */
function compact(rows: readonly RevenueAndExpensesRow[]) {
  return rows.map((r) => [
    r.tagValue,
    r.period,
    r.revenue.amount,
    r.expenses.amount,
    r.revenue.currency,
  ]);
}

describe('summarizeRevenueAndExpenses: what counts', () => {
  it('counts revenue without the tax, and nothing from the cash side', async () => {
    await postOk(userDb, sale(day(2026, 3, 15), 1000n, 250n, 'cafe'));

    const rows = await summarize();
    expect(rows).toEqual([
      {
        legalEntityId: ledger.legalEntityId,
        tagValue: 'cafe',
        period: '2026-03-01',
        revenue: money(1000n, 'EUR'),
        expenses: money(0n, 'EUR'),
      },
    ]);
  });

  it('counts expenses, and adds up several entries of one group', async () => {
    await postOk(userDb, sale(day(2026, 3, 1), 1000n, 250n, 'cafe'));
    await postOk(userDb, sale(day(2026, 3, 31), 400n, 100n, 'cafe'));
    await postOk(userDb, cost(day(2026, 3, 10), 300n, 'cafe'));

    expect(compact(await summarize())).toEqual([['cafe', '2026-03-01', 1400n, 300n, 'EUR']]);
  });

  it('nets a reversal on the same day to zero, and a later one lowers its own month', async () => {
    const sameDay = await postOk(userDb, sale(day(2026, 3, 15), 1000n, 250n, 'cafe'));
    const a = await reverse(userDb, { transactionId: sameDay.transaction.id });
    expect(isOk(a)).toBe(true);
    expect(compact(await summarize())).toEqual([['cafe', '2026-03-01', 0n, 0n, 'EUR']]);

    const later = await postOk(userDb, sale(day(2026, 3, 20), 700n, 175n, 'cafe'));
    const b = await reverse(userDb, {
      transactionId: later.transaction.id,
      effectiveDate: day(2026, 4, 2),
    });
    expect(isOk(b)).toBe(true);
    expect(compact(await summarize())).toEqual([
      ['cafe', '2026-03-01', 700n, 0n, 'EUR'],
      ['cafe', '2026-04-01', -700n, 0n, 'EUR'],
    ]);
  });
});

describe('summarizeRevenueAndExpenses: grouping', () => {
  it('separates tag values, and keeps legs without the tag as their own group', async () => {
    await postOk(userDb, sale(day(2026, 3, 15), 1000n, 250n, 'cafe'));
    await postOk(userDb, sale(day(2026, 3, 15), 2000n, 500n, 'restaurant'));
    await postOk(userDb, sale(day(2026, 3, 15), 50n, 0n, null));
    await postOk(userDb, cost(day(2026, 3, 15), 900n, null));

    // Nulls sort last in Postgres.
    expect(compact(await summarize())).toEqual([
      ['cafe', '2026-03-01', 1000n, 0n, 'EUR'],
      ['restaurant', '2026-03-01', 2000n, 0n, 'EUR'],
      [null, '2026-03-01', 50n, 900n, 'EUR'],
    ]);
  });

  it('groups by another tag key when asked', async () => {
    await postOk(userDb, {
      ...sale(day(2026, 3, 15), 1000n, 0n, 'cafe'),
      legs: [
        { accountId: ledger.cash, direction: 'debit', amount: money(1000n, 'EUR') },
        {
          accountId: ledger.revenue,
          direction: 'credit',
          amount: money(1000n, 'EUR'),
          tags: { [UNIT]: 'cafe', 'till.payment_method': 'card' },
        },
      ],
    });

    expect(compact(await summarize({ tagKey: 'till.payment_method' }))).toEqual([
      ['card', '2026-03-01', 1000n, 0n, 'EUR'],
    ]);
    expect(compact(await summarize({ tagKey: 'no.such_key' }))).toEqual([
      [null, '2026-03-01', 1000n, 0n, 'EUR'],
    ]);
  });

  it('cuts the range into days or months', async () => {
    await postOk(userDb, sale(day(2026, 3, 30), 100n, 0n, 'cafe'));
    await postOk(userDb, sale(day(2026, 3, 31), 200n, 0n, 'cafe'));
    await postOk(userDb, sale(day(2026, 4, 1), 400n, 0n, 'cafe'));

    expect(compact(await summarize({ granularity: 'month' }))).toEqual([
      ['cafe', '2026-03-01', 300n, 0n, 'EUR'],
      ['cafe', '2026-04-01', 400n, 0n, 'EUR'],
    ]);
    expect(compact(await summarize({ granularity: 'day' }))).toEqual([
      ['cafe', '2026-03-30', 100n, 0n, 'EUR'],
      ['cafe', '2026-03-31', 200n, 0n, 'EUR'],
      ['cafe', '2026-04-01', 400n, 0n, 'EUR'],
    ]);
  });

  it('includes both ends of the range and nothing outside it', async () => {
    await postOk(userDb, sale(day(2026, 3, 14), 1n, 0n, 'cafe'));
    await postOk(userDb, sale(day(2026, 3, 15), 10n, 0n, 'cafe'));
    await postOk(userDb, sale(day(2026, 3, 16), 100n, 0n, 'cafe'));
    await postOk(userDb, sale(day(2026, 3, 17), 1000n, 0n, 'cafe'));

    const twoDays = await summarize({
      from: day(2026, 3, 15),
      to: day(2026, 3, 16),
      granularity: 'day',
    });
    expect(compact(twoDays)).toEqual([
      ['cafe', '2026-03-15', 10n, 0n, 'EUR'],
      ['cafe', '2026-03-16', 100n, 0n, 'EUR'],
    ]);

    const oneDay = await summarize({ from: day(2026, 3, 15), to: day(2026, 3, 15) });
    expect(compact(oneDay)).toEqual([['cafe', '2026-03-01', 10n, 0n, 'EUR']]);

    expect(await summarize({ from: day(2025, 1, 1), to: day(2025, 12, 31) })).toEqual([]);
  });

  it('never adds amounts in different currencies', async () => {
    await postOk(userDb, sale(day(2026, 3, 15), 1000n, 250n, 'cafe'));
    await postOk(userDb, sale(day(2026, 3, 15), 700n, 0n, 'cafe', ledger, 'USD'));

    expect(compact(await summarize())).toEqual([
      ['cafe', '2026-03-01', 1000n, 0n, 'EUR'],
      ['cafe', '2026-03-01', 700n, 0n, 'USD'],
    ]);
  });

  it('keeps legal entities apart and can be narrowed to one', async () => {
    const other = await setupLedger(userDb, ACTOR_A, OIB_TWO, 'Second Co');
    await postOk(userDb, sale(day(2026, 3, 15), 1000n, 0n, 'cafe'));
    await postOk(userDb, sale(day(2026, 3, 15), 5000n, 0n, 'cafe', other));

    const all = await summarize();
    const byLegalEntity = new Map<LegalEntityId, bigint>(
      all.map((r) => [r.legalEntityId, r.revenue.amount]),
    );
    expect(all).toHaveLength(2);
    expect(byLegalEntity.get(ledger.legalEntityId)).toBe(1000n);
    expect(byLegalEntity.get(other.legalEntityId)).toBe(5000n);

    const narrowed = await summarize({ legalEntityId: other.legalEntityId });
    expect(narrowed.map((r) => [r.legalEntityId, r.revenue.amount])).toEqual([
      [other.legalEntityId, 5000n],
    ]);
  });

  it('adds up to the legal entity total across its groups', async () => {
    await postOk(userDb, sale(day(2026, 3, 1), 1000n, 250n, 'cafe'));
    await postOk(userDb, sale(day(2026, 3, 2), 2000n, 500n, 'restaurant'));
    await postOk(userDb, sale(day(2026, 3, 3), 300n, 75n, null));
    await postOk(userDb, cost(day(2026, 3, 4), 120n, 'cafe'));
    await postOk(userDb, cost(day(2026, 3, 5), 80n, null));

    const rows = await summarize();
    const revenue = rows.reduce((sum, r) => sum + r.revenue.amount, 0n);
    const expenses = rows.reduce((sum, r) => sum + r.expenses.amount, 0n);
    expect([revenue, expenses]).toEqual([3300n, 200n]);
  });
});

describe('summarizeRevenueAndExpenses: boundaries', () => {
  it('shows another tenant nothing', async () => {
    await postOk(userDb, sale(day(2026, 3, 15), 1000n, 250n, 'cafe'));
    expect(await summarize({}, ACTOR_B)).toEqual([]);
    expect(await summarize({ legalEntityId: ledger.legalEntityId }, ACTOR_B)).toEqual([]);
  });

  it('carries amounts beyond the safe range of a JS number exactly', async () => {
    const huge = 9_007_199_254_740_993n; // 2^53 + 1
    await postOk(userDb, sale(day(2026, 3, 15), huge, 0n, 'cafe'));
    await postOk(userDb, sale(day(2026, 3, 16), huge, 0n, 'cafe'));
    const rows = await summarize();
    expect(rows[0]?.revenue.amount).toBe(huge * 2n);
  });

  it('throws for a timestamp instead of a calendar date, and for a reversed range', async () => {
    await expect(summarize({ from: new Date('2026-03-15T10:00:00.000Z') })).rejects.toThrow(
      /calendar date at UTC midnight/,
    );
    await expect(summarize({ from: day(2026, 4, 1), to: day(2026, 3, 1) })).rejects.toThrow(
      /`from` is after `to`/,
    );
  });
});
