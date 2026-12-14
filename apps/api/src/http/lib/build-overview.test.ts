import {
  type BusinessUnitId,
  type LegalEntityId,
  money,
  unsafeBusinessUnitId,
  unsafeLegalEntityId,
} from '@bi/core';
import type { RevenueAndExpensesRow } from '@bi/financial';
import { type BusinessUnit, DEFAULT_BUSINESS_UNIT_TIME_ZONE } from '@bi/org';
import { describe, expect, it } from 'vitest';
import { buildOverview, enumeratePeriods } from './build-overview.js';

const LE_ONE = unsafeLegalEntityId('00000000-0000-0000-0000-0000000000e1');
const LE_TWO = unsafeLegalEntityId('00000000-0000-0000-0000-0000000000e2');
const CAFE = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000c1');
const RESTAURANT = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000c2');
const CLOSED = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000c3');
const ELSEWHERE = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000c4');

function unit(
  id: BusinessUnitId,
  name: string,
  legalEntityId: LegalEntityId = LE_ONE,
  isActive = true,
): BusinessUnit {
  return {
    id,
    tenantId: '00000000-0000-0000-0000-00000000aaaa',
    legalEntityId,
    name,
    industry: 'cafe',
    parentUnitId: null,
    city: null,
    address: null,
    businessDayStartHour: 0,
    timeZone: DEFAULT_BUSINESS_UNIT_TIME_ZONE,
    isActive,
    deactivatedAt: isActive ? null : new Date('2026-01-01T00:00:00.000Z'),
    metadata: {},
    createdAt: new Date('2025-01-01T00:00:00.000Z'),
    updatedAt: new Date('2025-01-01T00:00:00.000Z'),
  };
}

function row(
  tagValue: string | null,
  period: string,
  revenue: bigint,
  expenses: bigint,
  legalEntityId: LegalEntityId = LE_ONE,
  currency: 'EUR' | 'USD' = 'EUR',
): RevenueAndExpensesRow {
  return {
    legalEntityId,
    tagValue,
    period,
    revenue: money(revenue, currency),
    expenses: money(expenses, currency),
  };
}

/** `[revenue, expenses, result, currency]` for compact assertions. */
function amounts(
  list: ReadonlyArray<{
    revenue: { amount: bigint; currency: string };
    expenses: { amount: bigint };
    result: { amount: bigint };
  }>,
) {
  return list.map((a) => [
    a.revenue.amount,
    a.expenses.amount,
    a.result.amount,
    a.revenue.currency,
  ]);
}

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe('enumeratePeriods', () => {
  it('lists every day, both ends included', () => {
    expect(enumeratePeriods(day('2026-02-27'), day('2026-03-02'), 'day')).toEqual([
      '2026-02-27',
      '2026-02-28',
      '2026-03-01',
      '2026-03-02',
    ]);
    expect(enumeratePeriods(day('2026-03-15'), day('2026-03-15'), 'day')).toEqual(['2026-03-15']);
  });

  it('knows a leap day', () => {
    expect(enumeratePeriods(day('2028-02-28'), day('2028-03-01'), 'day')).toEqual([
      '2028-02-28',
      '2028-02-29',
      '2028-03-01',
    ]);
  });

  it('lists the first day of every month the range touches', () => {
    expect(enumeratePeriods(day('2026-11-20'), day('2027-02-03'), 'month')).toEqual([
      '2026-11-01',
      '2026-12-01',
      '2027-01-01',
      '2027-02-01',
    ]);
    expect(enumeratePeriods(day('2026-03-31'), day('2026-03-31'), 'month')).toEqual(['2026-03-01']);
  });
});

describe('buildOverview', () => {
  const units = [unit(RESTAURANT, 'Restoran'), unit(CAFE, 'Caffe bar')];
  const periods = ['2026-03-01', '2026-04-01'];

  it('gives each business unit its figures, sorted by name, with totals and a result', () => {
    const overview = buildOverview(
      units,
      [
        row(CAFE, '2026-03-01', 1000n, 300n),
        row(CAFE, '2026-04-01', 500n, 0n),
        row(RESTAURANT, '2026-03-01', 4000n, 1500n),
      ],
      periods,
    );

    expect(overview.periods).toEqual(periods);
    expect(overview.businessUnits.map((l) => l.businessUnit.name)).toEqual([
      'Caffe bar',
      'Restoran',
    ]);

    const cafe = overview.businessUnits[0];
    expect(amounts(cafe?.totals ?? [])).toEqual([[1500n, 300n, 1200n, 'EUR']]);
    expect(
      cafe?.periods.map((p) => [p.period, p.revenue.amount, p.expenses.amount, p.result.amount]),
    ).toEqual([
      ['2026-03-01', 1000n, 300n, 700n],
      ['2026-04-01', 500n, 0n, 500n],
    ]);

    expect(overview.unassigned).toEqual([]);
    expect(amounts(overview.totals)).toEqual([[5500n, 1800n, 3700n, 'EUR']]);
  });

  it('shows an active unit with nothing posted, with empty figures', () => {
    const overview = buildOverview(units, [row(CAFE, '2026-03-01', 1000n, 0n)], periods);
    const restaurant = overview.businessUnits.find((l) => l.businessUnit.id === RESTAURANT);
    expect(restaurant).toMatchObject({ totals: [], periods: [] });
  });

  it('shows an inactive unit only when it has figures', () => {
    const withClosed = [...units, unit(CLOSED, 'Zatvoreno', LE_ONE, false)];

    const quiet = buildOverview(withClosed, [row(CAFE, '2026-03-01', 1000n, 0n)], periods);
    expect(quiet.businessUnits.map((l) => l.businessUnit.id)).not.toContain(CLOSED);

    const busy = buildOverview(withClosed, [row(CLOSED, '2026-03-01', 200n, 0n)], periods);
    expect(busy.businessUnits.map((l) => l.businessUnit.id)).toContain(CLOSED);
  });

  it('puts untagged, unknown and wrong-company rows on the unassigned line of their legal entity', () => {
    const allUnits = [...units, unit(ELSEWHERE, 'Drugdje', LE_TWO)];
    const overview = buildOverview(
      allUnits,
      [
        row(CAFE, '2026-03-01', 1000n, 0n),
        row(null, '2026-03-01', 50n, 900n), // no tag
        row('not-a-unit', '2026-03-01', 7n, 0n), // names nothing
        row(ELSEWHERE, '2026-03-01', 30n, 0n, LE_ONE), // a unit of the other company
        row(ELSEWHERE, '2026-03-01', 600n, 0n, LE_TWO), // the same unit, posted correctly
        row(null, '2026-04-01', 0n, 10n, LE_TWO),
      ],
      periods,
    );

    expect(overview.unassigned.map((l) => l.legalEntityId)).toEqual([LE_ONE, LE_TWO]);
    expect(amounts(overview.unassigned[0]?.totals ?? [])).toEqual([[87n, 900n, -813n, 'EUR']]);
    expect(amounts(overview.unassigned[1]?.totals ?? [])).toEqual([[0n, 10n, -10n, 'EUR']]);

    const elsewhere = overview.businessUnits.find((l) => l.businessUnit.id === ELSEWHERE);
    expect(amounts(elsewhere?.totals ?? [])).toEqual([[600n, 0n, 600n, 'EUR']]);

    // Nothing was dropped: the grand total is every row.
    expect(amounts(overview.totals)).toEqual([[1687n, 910n, 777n, 'EUR']]);
  });

  it('keeps currencies apart on every level', () => {
    const overview = buildOverview(
      units,
      [
        row(CAFE, '2026-03-01', 1000n, 100n, LE_ONE, 'EUR'),
        row(CAFE, '2026-03-01', 700n, 0n, LE_ONE, 'USD'),
        row(RESTAURANT, '2026-03-01', 50n, 0n, LE_ONE, 'USD'),
      ],
      periods,
    );
    const cafe = overview.businessUnits[0];
    expect(amounts(cafe?.totals ?? [])).toEqual([
      [1000n, 100n, 900n, 'EUR'],
      [700n, 0n, 700n, 'USD'],
    ]);
    expect(cafe?.periods.map((p) => [p.period, p.revenue.currency])).toEqual([
      ['2026-03-01', 'EUR'],
      ['2026-03-01', 'USD'],
    ]);
    expect(amounts(overview.totals)).toEqual([
      [1000n, 100n, 900n, 'EUR'],
      [750n, 0n, 750n, 'USD'],
    ]);
  });

  it('returns empty figures when nothing was posted', () => {
    const overview = buildOverview(units, [], periods);
    expect(overview.businessUnits).toHaveLength(2);
    expect(overview.unassigned).toEqual([]);
    expect(overview.totals).toEqual([]);
  });
});

describe('buildOverview for a caller who does not reach everything', () => {
  const units = [
    unit(CAFE, 'Caffe bar'),
    unit(RESTAURANT, 'Restoran'),
    unit(ELSEWHERE, 'Drugdje', LE_TWO),
  ];
  const rows = [
    row(CAFE, '2026-03-01', 1000n, 300n),
    row(RESTAURANT, '2026-03-01', 4000n, 1500n),
    row(null, '2026-03-01', 70n, 0n),
    row(ELSEWHERE, '2026-03-01', 9000n, 0n, LE_TWO),
    row(null, '2026-03-01', 5n, 0n, LE_TWO),
  ];
  const periods = ['2026-03-01'];
  const nowhere = { unit: () => false, company: () => false };

  it('shows a venue grant its venue, and adds up nothing else', () => {
    const overview = buildOverview(units, rows, periods, {
      ...nowhere,
      unit: (u) => u.id === CAFE,
    });

    expect(overview.businessUnits.map((l) => l.businessUnit.name)).toEqual(['Caffe bar']);
    expect(overview.unassigned).toEqual([]);
    expect(amounts(overview.totals)).toEqual([[1000n, 300n, 700n, 'EUR']]);
  });

  it("does not turn a venue out of reach into its company's unassigned figures", () => {
    // Reaches company one as a whole, but (strangely) not its restaurant.
    const overview = buildOverview(units, rows, periods, {
      unit: (u) => u.id === CAFE,
      company: (id) => id === LE_ONE,
    });

    expect(overview.unassigned.map((l) => [l.legalEntityId, amounts(l.totals)])).toEqual([
      [LE_ONE, [[70n, 0n, 70n, 'EUR']]],
    ]);
    expect(amounts(overview.totals)).toEqual([[1070n, 300n, 770n, 'EUR']]);
  });

  it("shows a company grant its venues and the company's unassigned figures, not another's", () => {
    const overview = buildOverview(units, rows, periods, {
      unit: (u) => u.legalEntityId === LE_ONE,
      company: (id) => id === LE_ONE,
    });

    expect(overview.businessUnits.map((l) => l.businessUnit.name)).toEqual([
      'Caffe bar',
      'Restoran',
    ]);
    expect(overview.unassigned.map((l) => l.legalEntityId)).toEqual([LE_ONE]);
    expect(amounts(overview.totals)).toEqual([[5070n, 1800n, 3270n, 'EUR']]);
  });

  it('shows nothing to a caller who reaches nothing', () => {
    const overview = buildOverview(units, rows, periods, nowhere);

    expect(overview.businessUnits).toEqual([]);
    expect(overview.unassigned).toEqual([]);
    expect(overview.totals).toEqual([]);
  });

  it('shows everything when no reach is given', () => {
    expect(amounts(buildOverview(units, rows, periods).totals)).toEqual([
      [14075n, 1800n, 12275n, 'EUR'],
    ]);
  });
});
