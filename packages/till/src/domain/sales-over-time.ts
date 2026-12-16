import { type Currency, type Money, money } from '@bi/core';

/**
 * Sales over time: a venue's sales day by day and hour by hour over a
 * range of business days. See docs/modules/till.md, "Sales over time",
 * for what is counted and why.
 *
 * Pure: the rows come from the receipts.
 */

/** One business date in one currency. */
export type SalesOfDay = {
  /** At UTC midnight. */
  readonly businessDate: Date;
  readonly currency: Currency;
  /** Without VAT and consumption tax; cancellations negative. */
  readonly sales: Money;
  /** Sales issued less cancellations issued. */
  readonly transactions: number;
  /** Pieces sold; a cancellation's are negative. */
  readonly items: number;
};

/** One local clock hour of one business date in one currency. */
export type SalesOfHour = {
  readonly businessDate: Date;
  /** 0 to 23, in the unit's time zone. */
  readonly hour: number;
  readonly currency: Currency;
  readonly sales: Money;
  readonly transactions: number;
  readonly items: number;
};

export type SalesOverTime = {
  /** The hour the unit's business day starts at, so a reader can order hours. */
  readonly dayStartHour: number;
  /** By date, then currency. A date without receipts is absent. */
  readonly days: readonly SalesOfDay[];
  /** By date, then currency, then hour. */
  readonly hours: readonly SalesOfHour[];
};

/** The receipts of one business date, currency and local hour, added up. */
export type SalesOverTimeRow = {
  readonly businessDate: Date;
  readonly currency: Currency;
  readonly hour: number;
  readonly sales: bigint;
  readonly transactions: number;
  readonly items: number;
};

/** Adds each date's hours up into its day, and orders both lists. */
export function buildSalesOverTime(
  dayStartHour: number,
  rows: readonly SalesOverTimeRow[],
): SalesOverTime {
  const ordered = [...rows].sort(
    (a, b) =>
      a.businessDate.getTime() - b.businessDate.getTime() ||
      a.currency.localeCompare(b.currency) ||
      a.hour - b.hour,
  );

  const days = new Map<
    string,
    { row: SalesOverTimeRow; sales: bigint; transactions: number; items: number }
  >();
  for (const row of ordered) {
    const key = `${row.businessDate.toISOString()} ${row.currency}`;
    const sofar = days.get(key);
    days.set(key, {
      row: sofar?.row ?? row,
      sales: (sofar?.sales ?? 0n) + row.sales,
      transactions: (sofar?.transactions ?? 0) + row.transactions,
      items: (sofar?.items ?? 0) + row.items,
    });
  }

  return {
    dayStartHour,
    days: [...days.values()].map((day) => ({
      businessDate: day.row.businessDate,
      currency: day.row.currency,
      sales: money(day.sales, day.row.currency),
      transactions: day.transactions,
      items: day.items,
    })),
    hours: ordered.map((row) => ({
      businessDate: row.businessDate,
      hour: row.hour,
      currency: row.currency,
      sales: money(row.sales, row.currency),
      transactions: row.transactions,
      items: row.items,
    })),
  };
}
