import { type LegalEntityId, SYSTEM_ACTOR_ID, isOk, parseOib } from '@bi/core';
import { type Database, withExplicitTenant } from '@bi/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type Period,
  type PeriodInsertData,
  findContainedFinerOpenPeriods,
  findGoverningPeriod,
  findPeriodById,
  insertPeriod,
  isPeriodOverlapViolation,
  listPeriods,
  updatePeriodNotesField,
  updatePeriodStatusToClosed,
  updatePeriodStatusToLocked,
} from '../src/index.js';
import { bootstrapTestLegalEntity } from './helpers/bootstrap-legal-entity.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_TENANT_B,
  FINANCIAL_USER_A,
  FINANCIAL_USER_B,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

const OIB_A = (() => {
  const r = parseOib('18683136487');
  if (!isOk(r)) throw new Error('Test fixture OIB invalid');
  return r.value;
})();
const OIB_B = (() => {
  const r = parseOib('12345678903');
  if (!isOk(r)) throw new Error('Test fixture OIB invalid');
  return r.value;
})();

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
  await cleanupFinancialTestData(superuserDb);
});

afterAll(async () => {
  await cleanupFinancialTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupFinancialTestData(superuserDb);
});

async function setupLE(
  tenantId = FINANCIAL_TENANT_A,
  userId = FINANCIAL_USER_A,
  oib = OIB_A,
  name = 'Period Test LE',
) {
  return withExplicitTenant(userDb, tenantId, userId, (tx) =>
    bootstrapTestLegalEntity(tx, {
      tenantId,
      name,
      oib,
      vatId: null,
      fiscalYearStart: { month: 1, day: 1 },
      defaultCurrency: 'EUR',
    }),
  );
}

function isoDate(yyyy: number, mm: number, dd: number): Date {
  // UTC midnight so the value round-trips through Drizzle's
  // date(..., { mode: 'date' }) driver without timezone drift.
  const month = String(mm).padStart(2, '0');
  const day = String(dd).padStart(2, '0');
  return new Date(`${yyyy}-${month}-${day}T00:00:00.000Z`);
}

function defaultInsert(
  tenantId: string,
  legalEntityId: LegalEntityId,
  overrides: Partial<PeriodInsertData> = {},
): PeriodInsertData {
  return {
    tenantId,
    legalEntityId,
    periodKind: 'month',
    startDate: isoDate(2026, 1, 1),
    endDate: isoDate(2026, 1, 31),
    notes: null,
    metadata: {},
    createdBy: FINANCIAL_USER_A,
    ...overrides,
  };
}

describe('period-repository: insert + findById round-trip', () => {
  it('insertPeriod returns a hydrated Period, findPeriodById reads it back', async () => {
    const le = await setupLE();
    const inserted = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(tx, defaultInsert(FINANCIAL_TENANT_A, le.id)),
    );
    expect(inserted.periodKind).toBe('month');
    expect(inserted.status).toBe('open');
    expect(inserted.closedAt).toBeNull();
    expect(inserted.lockedAt).toBeNull();
    expect(inserted.notes).toBeNull();
    expect(inserted.createdBy).toBe(FINANCIAL_USER_A);

    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findPeriodById(tx, inserted.id),
    );
    expect(found).not.toBeNull();
    expect(found?.id).toBe(inserted.id);
  });

  it('SYSTEM_ACTOR_ID is accepted as createdBy (no FK constraint)', async () => {
    const le = await setupLE();
    const inserted = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(tx, defaultInsert(FINANCIAL_TENANT_A, le.id, { createdBy: SYSTEM_ACTOR_ID })),
    );
    expect(inserted.createdBy).toBe(SYSTEM_ACTOR_ID);
  });

  /**
   * Drizzle's `date(..., { mode: 'date' })` driver round-trips dates
   * through the postgres-js wire format. The risk is timezone drift
   * landing on the previous or following day. This explicit test covers
   * the boundary case (2026-01-31 — the last day of January) to catch
   * regressions if the column type or driver behavior changes.
   */
  it('startDate / endDate round-trip without timezone drift (boundary date)', async () => {
    const le = await setupLE();
    const startDate = new Date('2026-01-31T00:00:00.000Z');
    const endDate = new Date('2026-12-31T00:00:00.000Z');
    const inserted = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          // Use kind 'year' to avoid colliding with the default month seed
          // when other tests reuse the same date range; here the sole row
          // is fine but year is a good shape for end-of-Dec.
          periodKind: 'year',
          startDate,
          endDate,
        }),
      ),
    );
    expect(inserted.startDate.toISOString().slice(0, 10)).toBe('2026-01-31');
    expect(inserted.endDate.toISOString().slice(0, 10)).toBe('2026-12-31');

    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findPeriodById(tx, inserted.id),
    );
    expect(found?.startDate.toISOString().slice(0, 10)).toBe('2026-01-31');
    expect(found?.endDate.toISOString().slice(0, 10)).toBe('2026-12-31');
  });
});

describe('period-repository: same-kind overlap exclusion constraint', () => {
  it('rejects two same-kind periods with overlapping dates on the same LE', async () => {
    const le = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 1, 31),
        }),
      ),
    );
    let caught: unknown = null;
    try {
      await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        insertPeriod(
          tx,
          defaultInsert(FINANCIAL_TENANT_A, le.id, {
            startDate: isoDate(2026, 1, 15),
            endDate: isoDate(2026, 2, 14),
          }),
        ),
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).not.toBeNull();
    expect(isPeriodOverlapViolation(caught)).toBe(true);
  });

  it('accepts two same-kind periods on the same LE that are adjacent (no overlap)', async () => {
    const le = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 1, 31),
        }),
      ),
    );
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          startDate: isoDate(2026, 2, 1),
          endDate: isoDate(2026, 2, 28),
        }),
      ),
    );
  });

  it('accepts overlapping same-kind periods on different LegalEntities', async () => {
    const leA = await setupLE();
    const leB = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A, OIB_B, 'Other LE');
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, leA.id, {
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 1, 31),
        }),
      ),
    );
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, leB.id, {
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 1, 31),
        }),
      ),
    );
  });

  it('accepts overlapping different-kind periods on the same LE (year + month)', async () => {
    const le = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          periodKind: 'year',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 12, 31),
        }),
      ),
    );
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          periodKind: 'month',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 1, 31),
        }),
      ),
    );
  });
});

describe('period-repository: findGoverningPeriod', () => {
  it('returns the most-specific period containing the date (month wins over year)', async () => {
    const le = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, async (tx) => {
      await insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          periodKind: 'year',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 12, 31),
        }),
      );
      await insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          periodKind: 'quarter',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 3, 31),
        }),
      );
      await insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          periodKind: 'month',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 1, 31),
        }),
      );
    });

    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findGoverningPeriod(tx, le.id, isoDate(2026, 1, 15)),
    );
    expect(found).not.toBeNull();
    expect(found?.periodKind).toBe('month');
  });

  it('returns the year when no narrower period covers the date', async () => {
    const le = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          periodKind: 'year',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 12, 31),
        }),
      ),
    );
    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findGoverningPeriod(tx, le.id, isoDate(2026, 6, 15)),
    );
    expect(found?.periodKind).toBe('year');
  });

  it('returns the period regardless of status (caller inspects status)', async () => {
    const le = await setupLE();
    const month = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          periodKind: 'month',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 1, 31),
        }),
      ),
    );
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      updatePeriodStatusToClosed(tx, month.id, FINANCIAL_USER_A, {}),
    );
    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findGoverningPeriod(tx, le.id, isoDate(2026, 1, 15)),
    );
    expect(found?.id).toBe(month.id);
    expect(found?.status).toBe('closed');
  });

  it('returns null when no period covers the date', async () => {
    const le = await setupLE();
    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findGoverningPeriod(tx, le.id, isoDate(2026, 1, 15)),
    );
    expect(found).toBeNull();
  });

  it('does not see periods from another tenant (RLS)', async () => {
    const leA = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, leA.id, {
          periodKind: 'year',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 12, 31),
        }),
      ),
    );
    // Query from tenant B with the same legalEntityId (the LE itself is
    // also RLS-scoped, but the lookup runs in tenant B's frame so even
    // referencing leA.id surfaces as "not found" for the period as well).
    const fromOtherTenant = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_B,
      FINANCIAL_USER_B,
      (tx) => findGoverningPeriod(tx, leA.id, isoDate(2026, 6, 15)),
    );
    expect(fromOtherTenant).toBeNull();
  });
});

describe('period-repository: findContainedFinerOpenPeriods', () => {
  /**
   * Helper: insert a 12-month + 4-quarter + 1-year set, all open.
   */
  async function seedYearWithChildren(le: { id: LegalEntityId }): Promise<{
    year: Period;
    quarters: Period[];
    months: Period[];
  }> {
    return withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, async (tx) => {
      const year = await insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          periodKind: 'year',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 12, 31),
        }),
      );
      const quarterRanges: [number, number, number, number][] = [
        [1, 1, 3, 31],
        [4, 1, 6, 30],
        [7, 1, 9, 30],
        [10, 1, 12, 31],
      ];
      const quarters = await Promise.all(
        quarterRanges.map(([sm, sd, em, ed]) =>
          insertPeriod(
            tx,
            defaultInsert(FINANCIAL_TENANT_A, le.id, {
              periodKind: 'quarter',
              startDate: isoDate(2026, sm, sd),
              endDate: isoDate(2026, em, ed),
            }),
          ),
        ),
      );
      const monthRanges: [number, number, number][] = [
        [1, 1, 31],
        [2, 1, 28],
        [3, 1, 31],
        [4, 1, 30],
        [5, 1, 31],
        [6, 1, 30],
        [7, 1, 31],
        [8, 1, 31],
        [9, 1, 30],
        [10, 1, 31],
        [11, 1, 30],
        [12, 1, 31],
      ];
      const months: Period[] = [];
      for (const [m, sd, ed] of monthRanges) {
        const inserted = await insertPeriod(
          tx,
          defaultInsert(FINANCIAL_TENANT_A, le.id, {
            periodKind: 'month',
            startDate: isoDate(2026, m, sd),
            endDate: isoDate(2026, m, ed),
          }),
        );
        months.push(inserted);
      }
      return { year, quarters, months };
    });
  }

  it('returns all 12 open months and 4 open quarters when nothing is closed', async () => {
    const le = await setupLE();
    const { year } = await seedYearWithChildren(le);
    const open = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findContainedFinerOpenPeriods(tx, year),
    );
    expect(open).toHaveLength(16);
  });

  it('returns only the still-open finer periods (3 closed months + 9 open months + 4 open quarters)', async () => {
    const le = await setupLE();
    const { year, months } = await seedYearWithChildren(le);
    // Close the first three months.
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, async (tx) => {
      const m0 = months[0];
      const m1 = months[1];
      const m2 = months[2];
      if (!m0 || !m1 || !m2) throw new Error('fixture months missing');
      await updatePeriodStatusToClosed(tx, m0.id, FINANCIAL_USER_A, {});
      await updatePeriodStatusToClosed(tx, m1.id, FINANCIAL_USER_A, {});
      await updatePeriodStatusToClosed(tx, m2.id, FINANCIAL_USER_A, {});
    });
    const open = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findContainedFinerOpenPeriods(tx, year),
    );
    // 12 - 3 closed = 9 open months, plus 4 open quarters = 13.
    expect(open).toHaveLength(13);
    // None of the returned periods should have status != 'open'.
    expect(open.every((p) => p.status === 'open')).toBe(true);
  });

  it('returns empty when the year contains nothing finer', async () => {
    const le = await setupLE();
    const year = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          periodKind: 'year',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 12, 31),
        }),
      ),
    );
    const open = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findContainedFinerOpenPeriods(tx, year),
    );
    expect(open).toEqual([]);
  });

  it('returns empty for a month period (no finer kinds exist)', async () => {
    const le = await setupLE();
    const month = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          periodKind: 'month',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 1, 31),
        }),
      ),
    );
    const open = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findContainedFinerOpenPeriods(tx, month),
    );
    expect(open).toEqual([]);
  });
});

describe('period-repository: listPeriods cursor pagination', () => {
  it('paginates forward through (start_date, id) with stable ordering', async () => {
    const le = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, async (tx) => {
      // Five non-overlapping months.
      const months: [number, number, number][] = [
        [1, 1, 31],
        [2, 1, 28],
        [3, 1, 31],
        [4, 1, 30],
        [5, 1, 31],
      ];
      for (const [m, sd, ed] of months) {
        await insertPeriod(
          tx,
          defaultInsert(FINANCIAL_TENANT_A, le.id, {
            periodKind: 'month',
            startDate: isoDate(2026, m, sd),
            endDate: isoDate(2026, m, ed),
          }),
        );
      }
    });

    const page1 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listPeriods(tx, {}, null, 2),
    );
    expect(page1.periods).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listPeriods(tx, {}, page1.nextCursor, 2),
    );
    expect(page2.periods).toHaveLength(2);
    expect(page2.nextCursor).not.toBeNull();
    const page3 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listPeriods(tx, {}, page2.nextCursor, 2),
    );
    expect(page3.periods).toHaveLength(1);
    expect(page3.nextCursor).toBeNull();
  });

  it('filters by status with multi-value (open + closed), excluding locked', async () => {
    const le = await setupLE();
    const { ids } = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      async (tx) => {
        const open = await insertPeriod(
          tx,
          defaultInsert(FINANCIAL_TENANT_A, le.id, {
            periodKind: 'month',
            startDate: isoDate(2026, 1, 1),
            endDate: isoDate(2026, 1, 31),
          }),
        );
        const closed = await insertPeriod(
          tx,
          defaultInsert(FINANCIAL_TENANT_A, le.id, {
            periodKind: 'month',
            startDate: isoDate(2026, 2, 1),
            endDate: isoDate(2026, 2, 28),
          }),
        );
        await updatePeriodStatusToClosed(tx, closed.id, FINANCIAL_USER_A, {});
        const locked = await insertPeriod(
          tx,
          defaultInsert(FINANCIAL_TENANT_A, le.id, {
            periodKind: 'month',
            startDate: isoDate(2026, 3, 1),
            endDate: isoDate(2026, 3, 31),
          }),
        );
        await updatePeriodStatusToClosed(tx, locked.id, FINANCIAL_USER_A, {});
        await updatePeriodStatusToLocked(tx, locked.id, FINANCIAL_USER_A, {});
        return { ids: { open: open.id, closed: closed.id, locked: locked.id } };
      },
    );

    const page = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listPeriods(tx, { status: ['open', 'closed'] }, null, 50),
    );
    const returnedIds = page.periods.map((p) => p.id);
    expect(returnedIds).toContain(ids.open);
    expect(returnedIds).toContain(ids.closed);
    expect(returnedIds).not.toContain(ids.locked);
  });

  it('asOfDate returns periods containing the date', async () => {
    const le = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, async (tx) => {
      await insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          periodKind: 'year',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 12, 31),
        }),
      );
      await insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          periodKind: 'quarter',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 3, 31),
        }),
      );
      await insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          periodKind: 'month',
          startDate: isoDate(2026, 4, 1),
          endDate: isoDate(2026, 4, 30),
        }),
      );
    });

    const page = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listPeriods(tx, { asOfDate: isoDate(2026, 1, 15) }, null, 50),
    );
    // Year + Q1 contain Jan 15. April month does not.
    expect(page.periods).toHaveLength(2);
    expect(page.periods.map((p) => p.periodKind).sort()).toEqual(['quarter', 'year']);
  });
});

describe('period-repository: tenant isolation', () => {
  it('tenant A cannot see tenant B periods', async () => {
    const leA = await setupLE();
    const leB = await setupLE(FINANCIAL_TENANT_B, FINANCIAL_USER_B, OIB_A, 'B Test LE');
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, leA.id, {
          periodKind: 'month',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 1, 31),
        }),
      ),
    );
    await withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, (tx) =>
      insertPeriod(
        tx,
        defaultInsert(FINANCIAL_TENANT_B, leB.id, {
          periodKind: 'month',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 1, 31),
          createdBy: FINANCIAL_USER_B,
        }),
      ),
    );
    const aPage = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listPeriods(tx, {}, null, 50),
    );
    const bPage = await withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, (tx) =>
      listPeriods(tx, {}, null, 50),
    );
    expect(aPage.periods).toHaveLength(1);
    expect(bPage.periods).toHaveLength(1);
    expect(aPage.periods[0]?.tenantId).toBe(FINANCIAL_TENANT_A);
    expect(bPage.periods[0]?.tenantId).toBe(FINANCIAL_TENANT_B);
  });
});

describe('period-repository: notes update preserves empty-string vs null distinction', () => {
  it('null and empty string are stored distinctly', async () => {
    const le = await setupLE();
    const inserted = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertPeriod(tx, defaultInsert(FINANCIAL_TENANT_A, le.id)),
    );
    expect(inserted.notes).toBeNull();

    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      updatePeriodNotesField(tx, inserted.id, ''),
    );
    const empty = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findPeriodById(tx, inserted.id),
    );
    expect(empty?.notes).toBe('');

    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      updatePeriodNotesField(tx, inserted.id, null),
    );
    const cleared = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findPeriodById(tx, inserted.id),
    );
    expect(cleared?.notes).toBeNull();
  });
});
