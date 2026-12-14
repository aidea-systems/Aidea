import {
  type BusinessUnitId,
  type Currency,
  type LegalEntityId,
  type Money,
  add,
  isOk,
  money,
  sub,
} from '@bi/core';
import type { LedgerSummaryGranularity, RevenueAndExpensesRow } from '@bi/financial';
import type { BusinessUnit } from '@bi/org';

/**
 * The owner's overview: every business unit next to its revenue and
 * expenses, built from two things the composition root can see and no
 * module can: the business units (`org`) and the ledger summary grouped
 * by the tag `org.unit_id` (`financial`). See docs/architecture.md,
 * "The owner's overview".
 *
 * Pure: no database, no clock. The route does the reading.
 */

/** The tag every module sets on legs it posts for a business unit (ADR 0018). */
export const BUSINESS_UNIT_TAG = 'org.unit_id';

/** Figures in one currency. `result` is revenue minus expenses. */
export type OverviewAmounts = {
  readonly revenue: Money;
  readonly expenses: Money;
  readonly result: Money;
};

/** The figures of one period, in one currency. */
export type OverviewPeriodAmounts = OverviewAmounts & { readonly period: string };

/**
 * One line of the overview. `totals` has one entry per currency that
 * occurs on the line, sorted by currency code. `periods` lists only the
 * periods with figures, sorted by period and then currency; a period
 * that is absent is zero.
 */
export type OverviewLine = {
  readonly totals: readonly OverviewAmounts[];
  readonly periods: readonly OverviewPeriodAmounts[];
};

export type Overview = {
  /** Every period start in the range, in order, including empty ones. */
  readonly periods: readonly string[];
  /** Sorted by name. */
  readonly businessUnits: ReadonlyArray<{ readonly businessUnit: BusinessUnit } & OverviewLine>;
  /** At most one per legal entity, sorted by legal entity id. */
  readonly unassigned: ReadonlyArray<{ readonly legalEntityId: LegalEntityId } & OverviewLine>;
  /** Everything above added up, per currency. */
  readonly totals: readonly OverviewAmounts[];
};

/**
 * Every period start from `from` to `to`, as `YYYY-MM-DD`: each day, or
 * the first day of each month the range touches. Matches the `period`
 * values `summarizeRevenueAndExpenses` returns. Both dates are calendar
 * dates at UTC midnight, `from` not after `to`.
 */
export function enumeratePeriods(
  from: Date,
  to: Date,
  granularity: LedgerSummaryGranularity,
): string[] {
  const periods: string[] = [];
  if (granularity === 'day') {
    for (
      let cursor = new Date(from.getTime());
      cursor.getTime() <= to.getTime();
      cursor.setUTCDate(cursor.getUTCDate() + 1)
    ) {
      periods.push(cursor.toISOString().slice(0, 10));
    }
    return periods;
  }
  for (
    let cursor = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
    cursor.getTime() <= to.getTime();
    cursor.setUTCMonth(cursor.getUTCMonth() + 1)
  ) {
    periods.push(cursor.toISOString().slice(0, 10));
  }
  return periods;
}

/**
 * Join the business units with the ledger rows.
 *
 * Which line a row lands on:
 *   - the business unit whose id is the row's tag value, if that unit
 *     belongs to the row's legal entity;
 *   - otherwise the unassigned line of the row's legal entity. That
 *     covers legs with no tag, a tag that names no known unit, and a
 *     tag that names a unit of another legal entity. Nothing is
 *     dropped, so a legal entity's lines always add up to its total.
 *
 * Which business units appear: every active one in `units`, with empty
 * figures if nothing was posted, and an inactive one only if it has
 * figures.
 *
 * `rows` must come from `summarizeRevenueAndExpenses` with
 * `BUSINESS_UNIT_TAG` as the tag key. `units` should be every business
 * unit the rows could name, active or not.
 */
/**
 * What of the overview a caller reaches (ADR 0026). A venue's line is
 * shown when the caller's figures reach the venue. What was posted
 * without a venue belongs to a company as a whole, and is shown only to
 * a caller whose figures reach the company itself: a grant at one of its
 * venues does not.
 */
export type OverviewReach = {
  unit(unit: BusinessUnit): boolean;
  company(legalEntityId: LegalEntityId): boolean;
};

const EVERYTHING: OverviewReach = { unit: () => true, company: () => true };

export function buildOverview(
  units: readonly BusinessUnit[],
  rows: readonly RevenueAndExpensesRow[],
  periods: readonly string[],
  reach: OverviewReach = EVERYTHING,
): Overview {
  const unitsById = new Map<string, BusinessUnit>(units.map((unit) => [unit.id, unit]));
  const unitLines = new Map<BusinessUnitId, LineBuilder>();
  const unassignedLines = new Map<LegalEntityId, LineBuilder>();
  const grandTotal = new LineBuilder();

  for (const row of rows) {
    const tagged = row.tagValue === null ? undefined : unitsById.get(row.tagValue);
    const unit =
      tagged !== undefined && tagged.legalEntityId === row.legalEntityId ? tagged : undefined;
    // What the caller does not reach is left out before anything is
    // added up, so it is in no line and in no total. A venue's figures
    // out of reach must not turn up as the company's unassigned ones.
    if (unit === undefined ? !reach.company(row.legalEntityId) : !reach.unit(unit)) continue;
    const line =
      unit !== undefined
        ? getOrCreate(unitLines, unit.id)
        : getOrCreate(unassignedLines, row.legalEntityId);
    line.add(row.period, row.revenue, row.expenses);
    grandTotal.add(row.period, row.revenue, row.expenses);
  }

  const businessUnits = units
    .filter((unit) => reach.unit(unit) && (unit.isActive || unitLines.has(unit.id)))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((unit) => ({
      businessUnit: unit,
      ...(unitLines.get(unit.id) ?? new LineBuilder()).build(),
    }));

  const unassigned = [...unassignedLines.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([legalEntityId, line]) => ({ legalEntityId, ...line.build() }));

  return { periods, businessUnits, unassigned, totals: grandTotal.build().totals };
}

function getOrCreate<K>(map: Map<K, LineBuilder>, key: K): LineBuilder {
  const existing = map.get(key);
  if (existing !== undefined) return existing;
  const created = new LineBuilder();
  map.set(key, created);
  return created;
}

type Sums = { revenue: Money; expenses: Money };

/**
 * Accumulates the figures of one line, per currency and per period and
 * currency. All arithmetic goes through `Money`; amounts in different
 * currencies never meet because every bucket is keyed by currency.
 */
class LineBuilder {
  private readonly totals = new Map<Currency, Sums>();
  private readonly byPeriod = new Map<string, Map<Currency, Sums>>();

  add(period: string, revenue: Money, expenses: Money): void {
    accumulate(this.totals, revenue, expenses);
    let periodSums = this.byPeriod.get(period);
    if (periodSums === undefined) {
      periodSums = new Map();
      this.byPeriod.set(period, periodSums);
    }
    accumulate(periodSums, revenue, expenses);
  }

  build(): OverviewLine {
    const periods: OverviewPeriodAmounts[] = [];
    for (const period of [...this.byPeriod.keys()].sort()) {
      const sums = this.byPeriod.get(period);
      if (sums === undefined) continue;
      for (const amounts of toAmounts(sums)) {
        periods.push({ period, ...amounts });
      }
    }
    return { totals: toAmounts(this.totals), periods };
  }
}

function accumulate(sums: Map<Currency, Sums>, revenue: Money, expenses: Money): void {
  const current = sums.get(revenue.currency) ?? {
    revenue: money(0n, revenue.currency),
    expenses: money(0n, revenue.currency),
  };
  sums.set(revenue.currency, {
    revenue: sameCurrency(add(current.revenue, revenue)),
    expenses: sameCurrency(add(current.expenses, expenses)),
  });
}

function toAmounts(sums: Map<Currency, Sums>): OverviewAmounts[] {
  return [...sums.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, s]) => ({
      revenue: s.revenue,
      expenses: s.expenses,
      result: sameCurrency(sub(s.revenue, s.expenses)),
    }));
}

/**
 * Unwrap a `Money` operation whose operands are known to share a
 * currency. A mismatch here means a ledger row carried two currencies,
 * which the summary cannot produce: a broken invariant, so throw.
 */
function sameCurrency(result: ReturnType<typeof add>): Money {
  if (!isOk(result)) {
    throw new Error(
      `buildOverview: currency mismatch ${result.error.left}/${result.error.right} within one bucket`,
    );
  }
  return result.value;
}
