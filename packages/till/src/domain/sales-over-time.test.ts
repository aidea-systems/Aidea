import { money } from '@bi/core';
import { describe, expect, it } from 'vitest';
import { type SalesOverTimeRow, buildSalesOverTime } from './sales-over-time.js';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const row = (
  date: string,
  hour: number,
  sales: bigint,
  transactions: number,
  items: number,
  currency: 'EUR' | 'USD' = 'EUR',
): SalesOverTimeRow => ({ businessDate: day(date), currency, hour, sales, transactions, items });

describe('buildSalesOverTime', () => {
  it('adds the hours of a date into its day and orders both lists', () => {
    const sales = buildSalesOverTime(6, [
      row('2026-12-02', 9, -280n, -1, -1),
      row('2026-12-01', 20, 280n, 1, 1),
      row('2026-12-01', 9, 282n, 1, 2),
      row('2026-12-01', 14, 336n, 1, 1),
      row('2026-12-01', 10, 500n, 1, 1, 'USD'),
    ]);

    expect(sales.dayStartHour).toBe(6);
    expect(sales.days).toEqual([
      {
        businessDate: day('2026-12-01'),
        currency: 'EUR',
        sales: money(898n, 'EUR'),
        transactions: 3,
        items: 4,
      },
      {
        businessDate: day('2026-12-01'),
        currency: 'USD',
        sales: money(500n, 'USD'),
        transactions: 1,
        items: 1,
      },
      {
        businessDate: day('2026-12-02'),
        currency: 'EUR',
        sales: money(-280n, 'EUR'),
        transactions: -1,
        items: -1,
      },
    ]);
    expect(
      sales.hours.map((entry) => [
        entry.businessDate.toISOString().slice(0, 10),
        entry.currency,
        entry.hour,
      ]),
    ).toEqual([
      ['2026-12-01', 'EUR', 9],
      ['2026-12-01', 'EUR', 14],
      ['2026-12-01', 'EUR', 20],
      ['2026-12-01', 'USD', 10],
      ['2026-12-02', 'EUR', 9],
    ]);
    expect(sales.hours[0]).toMatchObject({ sales: money(282n, 'EUR'), transactions: 1, items: 2 });
  });

  it('is empty without receipts', () => {
    expect(buildSalesOverTime(0, [])).toEqual({ dayStartHour: 0, days: [], hours: [] });
  });
});
