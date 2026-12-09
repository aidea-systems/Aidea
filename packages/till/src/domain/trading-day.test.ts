import { money } from '@bi/core';
import { describe, expect, it } from 'vitest';
import { type TradingDayRow, buildTradingDay } from './trading-day.js';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const eur = (cents: bigint) => money(cents, 'EUR');

const row = (
  which: TradingDayRow['day'],
  hour: number,
  sales: bigint,
  rest: Partial<TradingDayRow> = {},
): TradingDayRow => ({
  day: which,
  currency: 'EUR',
  hour,
  soFar: which === 'today',
  sales,
  transactions: 1,
  items: 1,
  ...rest,
});

const base = {
  businessDate: day('2026-12-08'),
  comparableDate: day('2026-12-01'),
  asOf: new Date('2026-12-08T13:05:00.000Z'),
  currentHour: 14,
  dayStartHour: 0,
};

describe('buildTradingDay', () => {
  it('adds up today, the earlier day so far and the earlier day as a whole', () => {
    const built = buildTradingDay({
      ...base,
      rows: [
        row('today', 9, 1000n, { transactions: 3, items: 5 }),
        row('today', 14, 500n, { transactions: 1, items: 2 }),
        row('comparable', 9, 800n, { soFar: true, transactions: 2, items: 4 }),
        // The hour that holds "the same time a week ago": two rows.
        row('comparable', 14, 100n, { soFar: true }),
        row('comparable', 14, 300n, { soFar: false }),
        row('comparable', 20, 900n, { soFar: false, transactions: 4, items: 6 }),
      ],
    });

    expect(built.currencies).toHaveLength(1);
    const eurDay = built.currencies[0];
    expect(eurDay?.currency).toBe('EUR');
    expect(eurDay?.today).toEqual({ sales: eur(1500n), transactions: 4, items: 7 });
    expect(eurDay?.comparableSoFar).toEqual({ sales: eur(900n), transactions: 3, items: 5 });
    expect(eurDay?.comparableWholeDay).toEqual({ sales: eur(2100n), transactions: 8, items: 12 });
  });

  it('lists the hours from the first with a figure to the last, marking those not reached', () => {
    const built = buildTradingDay({
      ...base,
      rows: [row('today', 9, 1000n), row('comparable', 16, 300n, { soFar: false })],
    });
    const hours = built.currencies[0]?.hours ?? [];

    expect(hours.map((h) => h.hour)).toEqual([9, 10, 11, 12, 13, 14, 15, 16]);
    expect(hours.filter((h) => h.reached).map((h) => h.hour)).toEqual([9, 10, 11, 12, 13, 14]);
    expect(hours[0]?.today.sales).toEqual(eur(1000n));
    expect(hours[1]?.today).toEqual({ sales: eur(0n), transactions: 0, items: 0 });
    expect(hours[7]?.comparable.sales).toEqual(eur(300n));
  });

  it('runs to the current hour when nothing was sold since', () => {
    const built = buildTradingDay({ ...base, rows: [row('today', 9, 1000n)] });
    expect(built.currencies[0]?.hours.map((h) => h.hour)).toEqual([9, 10, 11, 12, 13, 14]);
  });

  it('orders the hours by the business day, across midnight', () => {
    // A night club whose day starts at 18:00; it is 01:xx now.
    const built = buildTradingDay({
      ...base,
      currentHour: 1,
      dayStartHour: 18,
      rows: [
        row('today', 22, 700n),
        row('today', 0, 400n),
        row('comparable', 3, 200n, { soFar: false }),
      ],
    });
    const hours = built.currencies[0]?.hours ?? [];

    expect(hours.map((h) => h.hour)).toEqual([22, 23, 0, 1, 2, 3]);
    expect(hours.filter((h) => h.reached).map((h) => h.hour)).toEqual([22, 23, 0, 1]);
  });

  it('counts a cancellation as it comes: negative sales, one transaction fewer', () => {
    const built = buildTradingDay({
      ...base,
      rows: [
        row('today', 10, 1000n, { transactions: 1, items: 3 }),
        row('today', 11, -1000n, { transactions: -1, items: -3 }),
      ],
    });
    expect(built.currencies[0]?.today).toEqual({ sales: eur(0n), transactions: 0, items: 0 });
  });

  it('keeps currencies apart, and has none without receipts', () => {
    const two = buildTradingDay({
      ...base,
      rows: [row('today', 9, 1000n), row('today', 9, 500n, { currency: 'USD' })],
    });
    expect(two.currencies.map((c) => c.currency)).toEqual(['EUR', 'USD']);
    expect(two.currencies[1]?.today.sales).toEqual(money(500n, 'USD'));

    const none = buildTradingDay({ ...base, rows: [] });
    expect(none.currencies).toEqual([]);
    expect(none.businessDate).toEqual(day('2026-12-08'));
    expect(none.comparableDate).toEqual(day('2026-12-01'));
  });

  it('refuses an hour that is not one', () => {
    expect(() => buildTradingDay({ ...base, currentHour: 24, rows: [] })).toThrow(/currentHour/);
    expect(() => buildTradingDay({ ...base, dayStartHour: -1, rows: [] })).toThrow(/dayStartHour/);
  });
});
