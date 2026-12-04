import {
  type LegalEntityId,
  type PeriodId,
  isErr,
  isOk,
  parseOib,
  runWithTenantContext,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type Period,
  closePeriod,
  createPeriod,
  findPeriodById,
  lockPeriod,
  updatePeriodNotes,
} from '../src/index.js';
import { createLegalEntity } from '../src/services/create-legal-entity.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_USER_A,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

const OIB_LE = (() => {
  const r = parseOib('18683136487');
  if (!isOk(r)) throw new Error('fixture OIB invalid');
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

function isoDate(yyyy: number, mm: number, dd: number): Date {
  const month = String(mm).padStart(2, '0');
  const day = String(dd).padStart(2, '0');
  return new Date(`${yyyy}-${month}-${day}T00:00:00.000Z`);
}

async function setupLE(): Promise<LegalEntityId> {
  const r = await runWithTenantContext(
    { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
    () => createLegalEntity(userDb, { name: 'Period Test Co', oib: OIB_LE }),
  );
  if (!isOk(r)) throw new Error(`setupLE failed: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

async function createPeriodOk(
  legalEntityId: LegalEntityId,
  kind: 'month' | 'quarter' | 'year',
  startDate: Date,
  endDate: Date,
): Promise<Period> {
  const r = await runWithTenantContext(
    { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
    () =>
      createPeriod(userDb, {
        legalEntityId,
        periodKind: kind,
        startDate,
        endDate,
      }),
  );
  if (!isOk(r)) throw new Error(`createPeriod failed: ${JSON.stringify(r.error)}`);
  return r.value;
}

describe('createPeriod', () => {
  it('happy path: creates an open period for a valid LE', async () => {
    const leId = await setupLE();
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createPeriod(userDb, {
          legalEntityId: leId,
          periodKind: 'month',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 1, 31),
        }),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.status).toBe('open');
    expect(r.value.closedAt).toBeNull();
    expect(r.value.lockedAt).toBeNull();
    expect(r.value.createdBy).toBe(FINANCIAL_USER_A);
    const history = r.value.metadata.status_history;
    expect(Array.isArray(history)).toBe(true);
    if (Array.isArray(history)) {
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({ event: 'create', from: 'open', to: 'open' });
    }
  });

  it('returns LegalEntityNotFound when the LE does not exist (or is inactive)', async () => {
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createPeriod(userDb, {
          // Sentinel-shaped UUID that doesn't exist.
          legalEntityId: '00000000-0000-0000-0000-0000000000aa' as LegalEntityId,
          periodKind: 'month',
          startDate: isoDate(2026, 1, 1),
          endDate: isoDate(2026, 1, 31),
        }),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('LegalEntityNotFound');
  });

  it('returns InvalidDateRange when startDate > endDate (pre-check, no DB roundtrip)', async () => {
    const leId = await setupLE();
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createPeriod(userDb, {
          legalEntityId: leId,
          periodKind: 'month',
          startDate: isoDate(2026, 2, 1),
          endDate: isoDate(2026, 1, 31),
        }),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('InvalidDateRange');
  });

  it('returns PeriodOverlap on same-kind overlap', async () => {
    const leId = await setupLE();
    await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createPeriod(userDb, {
          legalEntityId: leId,
          periodKind: 'month',
          startDate: isoDate(2026, 1, 15),
          endDate: isoDate(2026, 2, 14),
        }),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('PeriodOverlap');
  });

  it('different-kind overlap (year + month) is allowed', async () => {
    const leId = await setupLE();
    await createPeriodOk(leId, 'year', isoDate(2026, 1, 1), isoDate(2026, 12, 31));
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 6, 1), isoDate(2026, 6, 30));
    expect(month.periodKind).toBe('month');
  });
});

describe('closePeriod: monotonic transitions and idempotency', () => {
  it('open → closed: state advances and status_history is appended', async () => {
    const leId = await setupLE();
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, month.id, 'jan 2026 close'),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.status).toBe('closed');
    expect(r.value.closedAt).not.toBeNull();
    expect(r.value.closedBy).toBe(FINANCIAL_USER_A);
    expect(r.value.lockedAt).toBeNull();
    const history = r.value.metadata.status_history;
    if (Array.isArray(history)) {
      expect(history).toHaveLength(2);
      expect(history[1]).toMatchObject({
        event: 'close',
        from: 'open',
        to: 'closed',
        reason: 'jan 2026 close',
        by: FINANCIAL_USER_A,
      });
    }
  });

  it('closed → closed without reason is a true no-op (no UPDATE, updated_at preserved)', async () => {
    const leId = await setupLE();
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    const closed = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, month.id),
    );
    if (!isOk(closed)) throw new Error('first close failed');
    const updatedAtAfterFirst = closed.value.updatedAt.getTime();
    // Wait briefly so a second UPDATE would surface as a different timestamp.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const second = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, month.id),
    );
    expect(isOk(second)).toBe(true);
    if (!isOk(second)) return;
    expect(second.value.updatedAt.getTime()).toBe(updatedAtAfterFirst);
  });

  it('closed → closed WITH reason appends a no-op status_history entry without moving state-machine columns', async () => {
    const leId = await setupLE();
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    const first = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, month.id, 'first close'),
    );
    if (!isOk(first)) throw new Error('first close failed');
    const closedAtFirst = first.value.closedAt;

    const second = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, month.id, 'late note from auditor'),
    );
    expect(isOk(second)).toBe(true);
    if (!isOk(second)) return;
    expect(second.value.status).toBe('closed');
    // closedAt unchanged (state-machine columns not moved).
    expect(second.value.closedAt?.getTime()).toBe(closedAtFirst?.getTime());
    const history = second.value.metadata.status_history;
    if (Array.isArray(history)) {
      // create, close, close (no-op-with-reason).
      expect(history).toHaveLength(3);
      const last = history[history.length - 1];
      expect(last).toMatchObject({
        event: 'close',
        from: 'closed',
        to: 'closed',
        reason: 'late note from auditor',
      });
    }
  });

  it('locked → closed is idempotent (locked is past closed in the lifecycle)', async () => {
    const leId = await setupLE();
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, month.id),
    );
    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => lockPeriod(userDb, month.id),
    );
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, month.id),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.status).toBe('locked');
  });

  it('PeriodNotFound when id does not exist', async () => {
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, '00000000-0000-0000-0000-0000000000bb' as PeriodId, 'reason'),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('PeriodNotFound');
  });
});

describe('closePeriod: close-order check', () => {
  it('closing a year with all months and quarters closed succeeds', async () => {
    const leId = await setupLE();
    const year = await createPeriodOk(leId, 'year', isoDate(2026, 1, 1), isoDate(2026, 12, 31));
    // Just one month + one quarter to keep the test fast; close them
    // both, then close the year.
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    const quarter = await createPeriodOk(
      leId,
      'quarter',
      isoDate(2026, 1, 1),
      isoDate(2026, 3, 31),
    );
    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, month.id),
    );
    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, quarter.id),
    );
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, year.id),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.status).toBe('closed');
  });

  it('closing a year with an open contained month returns CannotClosePeriodWithOpenSubperiods', async () => {
    const leId = await setupLE();
    const year = await createPeriodOk(leId, 'year', isoDate(2026, 1, 1), isoDate(2026, 12, 31));
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, year.id),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    if (r.error.kind !== 'CannotClosePeriodWithOpenSubperiods') {
      throw new Error('wrong error kind');
    }
    expect(r.error.offendingPeriods).toContain(month.id);
  });

  it('closing a year with open quarters returns CannotClose...', async () => {
    const leId = await setupLE();
    const year = await createPeriodOk(leId, 'year', isoDate(2026, 1, 1), isoDate(2026, 12, 31));
    const q1 = await createPeriodOk(leId, 'quarter', isoDate(2026, 1, 1), isoDate(2026, 3, 31));
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, year.id),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    if (r.error.kind !== 'CannotClosePeriodWithOpenSubperiods') {
      throw new Error('wrong error kind');
    }
    expect(r.error.offendingPeriods).toContain(q1.id);
  });

  /**
   * Mixed-state scenario: the realistic "close the year at year-end"
   * flow where some children are already closed (early months done),
   * some quarters closed, but a tail of months and the last quarter is
   * still open. The error must contain ONLY the still-open offenders.
   */
  it('mixed children: error contains only the still-open offending periods', async () => {
    const leId = await setupLE();
    const year = await createPeriodOk(leId, 'year', isoDate(2026, 1, 1), isoDate(2026, 12, 31));
    // 4 months: first two closed, last two open.
    const m1 = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    const m2 = await createPeriodOk(leId, 'month', isoDate(2026, 2, 1), isoDate(2026, 2, 28));
    const m3 = await createPeriodOk(leId, 'month', isoDate(2026, 3, 1), isoDate(2026, 3, 31));
    const m4 = await createPeriodOk(leId, 'month', isoDate(2026, 4, 1), isoDate(2026, 4, 30));
    // 2 quarters: Q1 closed, Q2 open.
    const q1 = await createPeriodOk(leId, 'quarter', isoDate(2026, 1, 1), isoDate(2026, 3, 31));
    const q2 = await createPeriodOk(leId, 'quarter', isoDate(2026, 4, 1), isoDate(2026, 6, 30));
    // Close m1, m2, m3 (m3 is required so q1 can close).
    for (const id of [m1.id, m2.id, m3.id]) {
      const r = await runWithTenantContext(
        { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
        () => closePeriod(userDb, id),
      );
      if (!isOk(r)) throw new Error(`close month ${id} failed`);
    }
    // Close Q1.
    const closeQ1 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, q1.id),
    );
    if (!isOk(closeQ1)) throw new Error('close Q1 failed');

    // Now try to close the year. It should fail with offendingPeriods
    // containing m4 and q2 — but NOT m1/m2/m3 (closed) or q1 (closed).
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, year.id),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    if (r.error.kind !== 'CannotClosePeriodWithOpenSubperiods') {
      throw new Error('wrong error kind');
    }
    const offending = new Set(r.error.offendingPeriods);
    expect(offending.has(m4.id)).toBe(true);
    expect(offending.has(q2.id)).toBe(true);
    expect(offending.has(m1.id)).toBe(false);
    expect(offending.has(m2.id)).toBe(false);
    expect(offending.has(m3.id)).toBe(false);
    expect(offending.has(q1.id)).toBe(false);
  });
});

describe('lockPeriod: monotonic transitions and idempotency', () => {
  it('closed → locked: state advances and status_history is appended', async () => {
    const leId = await setupLE();
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, month.id),
    );
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => lockPeriod(userDb, month.id, 'tax filing complete'),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.status).toBe('locked');
    expect(r.value.lockedAt).not.toBeNull();
    expect(r.value.lockedBy).toBe(FINANCIAL_USER_A);
    // closedAt is preserved from the prior close; locked passes through closed.
    expect(r.value.closedAt).not.toBeNull();
    const history = r.value.metadata.status_history;
    if (Array.isArray(history)) {
      const last = history[history.length - 1];
      expect(last).toMatchObject({
        event: 'lock',
        from: 'closed',
        to: 'locked',
        reason: 'tax filing complete',
      });
    }
  });

  it('open → CannotLockOpenPeriod', async () => {
    const leId = await setupLE();
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => lockPeriod(userDb, month.id),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('CannotLockOpenPeriod');
  });

  it('locked → locked without reason is a true no-op', async () => {
    const leId = await setupLE();
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, month.id),
    );
    const locked = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => lockPeriod(userDb, month.id),
    );
    if (!isOk(locked)) throw new Error('first lock failed');
    const updatedAtAfterFirst = locked.value.updatedAt.getTime();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const second = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => lockPeriod(userDb, month.id),
    );
    expect(isOk(second)).toBe(true);
    if (!isOk(second)) return;
    expect(second.value.updatedAt.getTime()).toBe(updatedAtAfterFirst);
  });

  it('locked → locked WITH reason appends no-op status_history without moving state-machine columns', async () => {
    const leId = await setupLE();
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, month.id),
    );
    const first = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => lockPeriod(userDb, month.id, 'tax filed'),
    );
    if (!isOk(first)) throw new Error('first lock failed');
    const lockedAtFirst = first.value.lockedAt;

    const second = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => lockPeriod(userDb, month.id, 'auditor remark'),
    );
    expect(isOk(second)).toBe(true);
    if (!isOk(second)) return;
    expect(second.value.lockedAt?.getTime()).toBe(lockedAtFirst?.getTime());
    const history = second.value.metadata.status_history;
    if (Array.isArray(history)) {
      const last = history[history.length - 1];
      expect(last).toMatchObject({
        event: 'lock',
        from: 'locked',
        to: 'locked',
        reason: 'auditor remark',
      });
    }
  });

  it('PeriodNotFound when id does not exist', async () => {
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => lockPeriod(userDb, '00000000-0000-0000-0000-0000000000bb' as PeriodId),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('PeriodNotFound');
  });
});

describe('updatePeriodNotes', () => {
  it('updates notes on an open period', async () => {
    const leId = await setupLE();
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updatePeriodNotes(userDb, month.id, 'noticed an unusual entry'),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.notes).toBe('noticed an unusual entry');
  });

  it('idempotent: setting notes to the same value does not move updated_at', async () => {
    const leId = await setupLE();
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    const first = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updatePeriodNotes(userDb, month.id, 'first note'),
    );
    if (!isOk(first)) throw new Error('first update failed');
    const updatedAtFirst = first.value.updatedAt.getTime();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const second = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updatePeriodNotes(userDb, month.id, 'first note'),
    );
    expect(isOk(second)).toBe(true);
    if (!isOk(second)) return;
    expect(second.value.updatedAt.getTime()).toBe(updatedAtFirst);
  });

  it('preserves empty-string vs null distinction', async () => {
    const leId = await setupLE();
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    const empty = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updatePeriodNotes(userDb, month.id, ''),
    );
    expect(isOk(empty)).toBe(true);
    if (isOk(empty)) expect(empty.value.notes).toBe('');
    const nulled = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updatePeriodNotes(userDb, month.id, null),
    );
    expect(isOk(nulled)).toBe(true);
    if (isOk(nulled)) expect(nulled.value.notes).toBeNull();
  });

  it('accepts edits on a locked period (notes are operator annotations, not ledger data)', async () => {
    const leId = await setupLE();
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, month.id),
    );
    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => lockPeriod(userDb, month.id),
    );
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updatePeriodNotes(userDb, month.id, 'amendment after audit'),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.notes).toBe('amendment after audit');
    expect(r.value.status).toBe('locked');
  });

  it('PeriodNotFound when id does not exist', async () => {
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updatePeriodNotes(userDb, '00000000-0000-0000-0000-0000000000bb' as PeriodId, 'x'),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('PeriodNotFound');
  });
});

describe('Period services: status_history evolves correctly across transitions', () => {
  it('full lifecycle: create + close + lock yields three entries with correct from/to chain', async () => {
    const leId = await setupLE();
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => closePeriod(userDb, month.id, 'eom'),
    );
    const final = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => lockPeriod(userDb, month.id, 'tax filed'),
    );
    if (!isOk(final)) throw new Error('lock failed');
    const history = final.value.metadata.status_history;
    expect(Array.isArray(history)).toBe(true);
    if (Array.isArray(history)) {
      expect(history).toHaveLength(3);
      expect(history[0]).toMatchObject({ event: 'create', from: 'open', to: 'open' });
      expect(history[1]).toMatchObject({ event: 'close', from: 'open', to: 'closed' });
      expect(history[2]).toMatchObject({ event: 'lock', from: 'closed', to: 'locked' });
    }
  });
});

// Sanity: confirm the period exists via a final findPeriodById through
// the public API so the public surface is exercised.
describe('Period public-API smoke', () => {
  it('findPeriodById round-trips through the @bi/financial public surface', async () => {
    const leId = await setupLE();
    const month = await createPeriodOk(leId, 'month', isoDate(2026, 1, 1), isoDate(2026, 1, 31));
    const found = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => withTenantTx(userDb, (tx) => findPeriodById(tx, month.id)),
    );
    expect(found).not.toBeNull();
    expect(found?.id).toBe(month.id);
  });
});
