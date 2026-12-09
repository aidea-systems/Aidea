import { type Currency, type Money, add, isOk, money } from '@bi/core';

/**
 * The trading day: what a venue has sold so far today, hour by hour,
 * beside the same weekday a week earlier. See docs/modules/till.md,
 * "The trading day", for what is counted and why.
 *
 * Pure: the rows come from the receipts, the moment and the unit's
 * start hour are arguments.
 */

/** Sales without tax, transactions (sales less cancellations) and pieces sold. */
export type TradingFigures = {
  readonly sales: Money;
  readonly transactions: number;
  readonly items: number;
};

/** One local clock hour of the business day. */
export type TradingHour = {
  /** 0 to 23, in the unit's time zone. */
  readonly hour: number;
  /** False for an hour of today that has not begun. */
  readonly reached: boolean;
  readonly today: TradingFigures;
  /** The whole of the same hour on the earlier day. */
  readonly comparable: TradingFigures;
};

export type TradingDayOfCurrency = {
  readonly currency: Currency;
  readonly today: TradingFigures;
  /** The earlier day up to the same local clock time. */
  readonly comparableSoFar: TradingFigures;
  readonly comparableWholeDay: TradingFigures;
  /** In the order of the business day. */
  readonly hours: readonly TradingHour[];
};

export type TradingDay = {
  /** The unit's current business day, at UTC midnight. */
  readonly businessDate: Date;
  /** The business date seven days earlier. */
  readonly comparableDate: Date;
  /** The moment the figures are of. */
  readonly asOf: Date;
  /** One entry per currency with a receipt on either day; normally one, none without receipts. */
  readonly currencies: readonly TradingDayOfCurrency[];
};

/**
 * What the receipts of one day, currency and hour add up to, as the
 * repository reads it. The earlier day's hour that contains "the same
 * time a week ago" comes as two rows: the part up to that time
 * (`soFar`) and the rest.
 */
export type TradingDayRow = {
  readonly day: 'today' | 'comparable';
  readonly currency: Currency;
  readonly hour: number;
  readonly soFar: boolean;
  readonly sales: bigint;
  readonly transactions: number;
  readonly items: number;
};

export type BuildTradingDayInput = {
  readonly businessDate: Date;
  readonly comparableDate: Date;
  readonly asOf: Date;
  /** The local clock hour of `asOf` in the unit's time zone. */
  readonly currentHour: number;
  /** The hour the unit's business day starts. */
  readonly dayStartHour: number;
  readonly rows: readonly TradingDayRow[];
};

const HOURS_IN_DAY = 24;

export function buildTradingDay(input: BuildTradingDayInput): TradingDay {
  const { dayStartHour, currentHour } = input;
  for (const [name, hour] of [
    ['dayStartHour', dayStartHour],
    ['currentHour', currentHour],
  ] as const) {
    if (!Number.isInteger(hour) || hour < 0 || hour >= HOURS_IN_DAY) {
      throw new Error(`buildTradingDay: ${name} must be a whole number 0 to 23, got ${hour}`);
    }
  }
  // Where an hour stands in the business day: the start hour is first.
  const position = (hour: number): number => (hour - dayStartHour + HOURS_IN_DAY) % HOURS_IN_DAY;
  const hourAt = (pos: number): number => (pos + dayStartHour) % HOURS_IN_DAY;
  const now = position(currentHour);

  const currencies = [...new Set(input.rows.map((row) => row.currency))].sort();
  return {
    businessDate: input.businessDate,
    comparableDate: input.comparableDate,
    asOf: input.asOf,
    currencies: currencies.map((currency) => {
      const rows = input.rows.filter((row) => row.currency === currency);
      const total = (subset: readonly TradingDayRow[]): TradingFigures =>
        subset.reduce<TradingFigures>(
          (sum, row) => ({
            sales: plus(sum.sales, money(row.sales, currency)),
            transactions: sum.transactions + row.transactions,
            items: sum.items + row.items,
          }),
          { sales: money(0n, currency), transactions: 0, items: 0 },
        );
      const ofToday = rows.filter((row) => row.day === 'today');
      const ofComparable = rows.filter((row) => row.day === 'comparable');

      const positions = rows.map((row) => position(row.hour));
      const first = Math.min(...positions);
      const last = Math.max(now, ...positions);
      const hours: TradingHour[] = [];
      for (let pos = first; pos <= last; pos += 1) {
        const hour = hourAt(pos);
        hours.push({
          hour,
          reached: pos <= now,
          today: total(ofToday.filter((row) => row.hour === hour)),
          comparable: total(ofComparable.filter((row) => row.hour === hour)),
        });
      }
      return {
        currency,
        today: total(ofToday),
        comparableSoFar: total(ofComparable.filter((row) => row.soFar)),
        comparableWholeDay: total(ofComparable),
        hours,
      };
    }),
  };
}

function plus(a: Money, b: Money): Money {
  const sum = add(a, b);
  // Both are built here in the one currency.
  if (!isOk(sum)) throw new Error('buildTradingDay: amounts of two currencies were added');
  return sum.value;
}
