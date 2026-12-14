import { type Database, tenants, userTenantAccess } from '@bi/db';
import { legalEntities } from '@bi/financial';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

const TENANT_A = '00000000-0000-0000-0000-00000000e001';
const TENANT_B = '00000000-0000-0000-0000-00000000e002';
const USER_A = '00000000-0000-0000-0000-0000000000e1';
const USER_B = '00000000-0000-0000-0000-0000000000e2';

const OIB_RAW_A = '18683136487';
const OIB_RAW_B = '11111111119';

let app: FastifyInstance;
let serviceDb: Database;
let userDb: Database;
let superuserDb: Database;

async function cleanupTestData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql.raw(`delete from app.periods where tenant_id in ('${TENANT_A}', '${TENANT_B}')`),
    );
    await tx.execute(
      sql.raw(`delete from app.party_tax_ids where tenant_id in ('${TENANT_A}', '${TENANT_B}')`),
    );
    await tx.execute(
      sql.raw(`delete from app.parties where tenant_id in ('${TENANT_A}', '${TENANT_B}')`),
    );
    await tx.execute(
      sql.raw(`delete from app.legal_entities where tenant_id in ('${TENANT_A}', '${TENANT_B}')`),
    );
  });
}

async function seedLegalEntity(tenantId: string, oib: string, name = 'Period API LE') {
  return serviceDb.transaction(async (tx) => {
    const inserted = await tx
      .insert(legalEntities)
      .values({
        tenantId,
        name,
        oib,
        vatId: null,
        fiscalYearStart: { month: 1, day: 1 },
        defaultCurrency: 'EUR',
        basePartyId: sql`gen_random_uuid()`,
      })
      .returning({ id: legalEntities.id, basePartyId: legalEntities.basePartyId });
    const row = inserted[0];
    if (!row) throw new Error('seedLegalEntity: returning() yielded no row');
    await tx.execute(
      sql.raw(
        `insert into app.parties (id, tenant_id, legal_entity_id, type, legal_name, display_name, relationships) values ('${row.basePartyId}', '${tenantId}', '${row.id}', 'self', '${name}', '${name}', '{"is_customer":false,"is_supplier":false,"is_employee":false,"is_tax_authority":false,"is_bank":false,"is_self":true}')`,
      ),
    );
    return row;
  });
}

/**
 * The app's clock. It stands long after every period these tests close,
 * so the rule on when a period may be closed does not interfere; the
 * test of that rule moves it.
 */
const LONG_AFTER = new Date('2030-01-01T00:00:00.000Z');
let now = LONG_AFTER;

beforeAll(async () => {
  ({ app, serviceDb, userDb, superuserDb } = await buildTestApp({ clock: () => now }));

  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'Periods Test Tenant A' },
      { id: TENANT_B, name: 'Periods Test Tenant B' },
    ])
    .onConflictDoNothing();

  for (const row of [
    { userId: USER_A, tenantId: TENANT_A, roles: ['owner'], isActive: true },
    { userId: USER_B, tenantId: TENANT_B, roles: ['owner'], isActive: true },
  ]) {
    await serviceDb
      .insert(userTenantAccess)
      .values(row)
      .onConflictDoUpdate({
        target: [userTenantAccess.userId, userTenantAccess.tenantId],
        set: { roles: row.roles, isActive: row.isActive },
      });
    await ensureOwnerAtGroup(serviceDb, row);
  }

  await cleanupTestData(superuserDb);
  await app.ready();
});

afterAll(async () => {
  await cleanupTestData(superuserDb);
  await app.close();
});

beforeEach(async () => {
  await cleanupTestData(superuserDb);
  now = LONG_AFTER;
});

async function getJson<T>(token: string, url: string): Promise<{ status: number; body: T }> {
  const res = await app.inject({
    method: 'GET',
    url,
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: res.statusCode, body: res.json() as T };
}

async function postJson<T>(
  token: string,
  url: string,
  payload: Record<string, unknown>,
): Promise<{ status: number; body: T }> {
  const res = await app.inject({
    method: 'POST',
    url,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    payload,
  });
  return { status: res.statusCode, body: res.json() as T };
}

async function patchJson<T>(
  token: string,
  url: string,
  payload: Record<string, unknown>,
): Promise<{ status: number; body: T }> {
  const res = await app.inject({
    method: 'PATCH',
    url,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    payload,
  });
  return { status: res.statusCode, body: res.json() as T };
}

type PeriodResponse = {
  id: string;
  legalEntityId: string;
  periodKind: string;
  startDate: string;
  endDate: string;
  status: string;
  closedAt: string | null;
  closedBy: string | null;
  lockedAt: string | null;
  lockedBy: string | null;
  notes: string | null;
  metadata: Record<string, unknown>;
  createdBy: string;
};

async function createPeriodViaApi(
  token: string,
  body: Record<string, unknown>,
): Promise<PeriodResponse> {
  const res = await postJson<PeriodResponse & { error?: string }>(token, '/v1/periods', body);
  if (res.status !== 201) {
    throw new Error(`createPeriodViaApi: status=${res.status} body=${JSON.stringify(res.body)}`);
  }
  return res.body;
}

describe('GET /v1/periods — auth boundary', () => {
  it('returns 401 without Authorization header', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/periods' });
    expect(res.statusCode).toBe(401);
  });
});

describe('POST /v1/periods', () => {
  it('creates an open Period (201)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const period = await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    expect(period.status).toBe('open');
    expect(period.startDate).toBe('2026-01-01');
    expect(period.endDate).toBe('2026-01-31');
    expect(period.closedAt).toBeNull();
    expect(period.lockedAt).toBeNull();
    expect(period.createdBy).toBe(USER_A);
  });

  it('rejects invalid date format with 400', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const res = await postJson<{ error: string }>(token, '/v1/periods', {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '01/15/2026',
      endDate: '2026-01-31',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_body');
  });

  it('rejects calendar-invalid date (Feb 30) with 400', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const res = await postJson<{ error: string }>(token, '/v1/periods', {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-02-01',
      endDate: '2026-02-30',
    });
    expect(res.status).toBe(400);
  });

  it('rejects startDate > endDate with 400 invalid_date_range', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const res = await postJson<{ error: string }>(token, '/v1/periods', {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-02-01',
      endDate: '2026-01-31',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_date_range');
  });

  it('rejects same-kind overlap with 409 PeriodOverlap', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    const res = await postJson<{ error: string }>(token, '/v1/periods', {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-15',
      endDate: '2026-02-14',
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('PeriodOverlap');
  });

  it('rejects unknown body keys (status, closedAt, etc.) with 400', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const res = await postJson<{ error: string }>(token, '/v1/periods', {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
      status: 'closed',
    });
    expect(res.status).toBe(400);
  });
});

describe('GET /v1/periods', () => {
  it('returns empty list for a fresh tenant', async () => {
    const token = await signTestJwt(USER_A);
    const { status, body } = await getJson<{ periods: unknown[]; nextCursor: string | null }>(
      token,
      '/v1/periods',
    );
    expect(status).toBe(200);
    expect(body.periods).toEqual([]);
    expect(body.nextCursor).toBeNull();
  });

  it('returns periods ordered by (start_date, id)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-03-01',
      endDate: '2026-03-31',
    });
    await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-02-01',
      endDate: '2026-02-28',
    });
    const { body } = await getJson<{ periods: PeriodResponse[] }>(token, '/v1/periods');
    expect(body.periods.map((p) => p.startDate)).toEqual([
      '2026-01-01',
      '2026-02-01',
      '2026-03-01',
    ]);
  });

  it('filters by ?status with comma-separated multi-value', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const open = await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    const m2 = await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-02-01',
      endDate: '2026-02-28',
    });
    await postJson(token, `/v1/periods/${m2.id}/close`, {});
    const m3 = await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-03-01',
      endDate: '2026-03-31',
    });
    await postJson(token, `/v1/periods/${m3.id}/close`, {});
    await postJson(token, `/v1/periods/${m3.id}/lock`, {});
    const { body } = await getJson<{ periods: PeriodResponse[] }>(
      token,
      '/v1/periods?status=open,closed',
    );
    const ids = body.periods.map((p) => p.id);
    expect(ids).toContain(open.id);
    expect(ids).toContain(m2.id);
    expect(ids).not.toContain(m3.id);
  });

  it('?asOfDate returns periods containing the date', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'year',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
    });
    await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'quarter',
      startDate: '2026-01-01',
      endDate: '2026-03-31',
    });
    await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-04-01',
      endDate: '2026-04-30',
    });
    const { body } = await getJson<{ periods: PeriodResponse[] }>(
      token,
      '/v1/periods?asOfDate=2026-01-15',
    );
    const kinds = body.periods.map((p) => p.periodKind).sort();
    expect(kinds).toEqual(['quarter', 'year']);
  });

  it('paginates forward via cursor', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    for (const [m, ed] of [
      [1, 31],
      [2, 28],
      [3, 31],
      [4, 30],
      [5, 31],
    ] as const) {
      await createPeriodViaApi(token, {
        legalEntityId: le.id,
        periodKind: 'month',
        startDate: `2026-${String(m).padStart(2, '0')}-01`,
        endDate: `2026-${String(m).padStart(2, '0')}-${String(ed).padStart(2, '0')}`,
      });
    }
    const page1 = await getJson<{ periods: PeriodResponse[]; nextCursor: string | null }>(
      token,
      '/v1/periods?limit=2',
    );
    expect(page1.body.periods).toHaveLength(2);
    expect(page1.body.nextCursor).not.toBeNull();
    const page2 = await getJson<{ periods: PeriodResponse[]; nextCursor: string | null }>(
      token,
      `/v1/periods?limit=2&cursor=${page1.body.nextCursor}`,
    );
    expect(page2.body.periods).toHaveLength(2);
    const page3 = await getJson<{ periods: PeriodResponse[]; nextCursor: string | null }>(
      token,
      `/v1/periods?limit=2&cursor=${page2.body.nextCursor}`,
    );
    expect(page3.body.periods).toHaveLength(1);
    expect(page3.body.nextCursor).toBeNull();
  });
});

describe('GET /v1/periods/:id', () => {
  it('returns 200 + the period for an authorized request', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const created = await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    const { status, body } = await getJson<PeriodResponse>(token, `/v1/periods/${created.id}`);
    expect(status).toBe(200);
    expect(body.id).toBe(created.id);
  });

  it('returns 404 when not found', async () => {
    const token = await signTestJwt(USER_A);
    const { status } = await getJson(token, '/v1/periods/00000000-0000-0000-0000-0000000000aa');
    expect(status).toBe(404);
  });

  it('returns 400 for malformed id', async () => {
    const token = await signTestJwt(USER_A);
    const { status } = await getJson(token, '/v1/periods/not-a-uuid');
    expect(status).toBe(400);
  });
});

describe('POST /v1/periods/:id/close', () => {
  it('open → closed (200)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const period = await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    const res = await postJson<PeriodResponse>(token, `/v1/periods/${period.id}/close`, {
      reason: 'eom',
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('closed');
    expect(res.body.closedAt).not.toBeNull();
    expect(res.body.closedBy).toBe(USER_A);
  });

  it('answers 409 PeriodNotYetClosable until two days after the last day', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const period = await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });

    now = new Date('2026-02-01T23:00:00.000Z');
    const tooEarly = await postJson<{
      error: string;
      id: string;
      endDate: string;
      closableFrom: string;
    }>(token, `/v1/periods/${period.id}/close`, {});
    expect(tooEarly.status).toBe(409);
    expect(tooEarly.body).toEqual({
      error: 'PeriodNotYetClosable',
      id: period.id,
      endDate: '2026-01-31',
      closableFrom: '2026-02-02',
    });

    now = new Date('2026-02-02T00:00:00.000Z');
    const closed = await postJson<PeriodResponse>(token, `/v1/periods/${period.id}/close`, {});
    expect(closed.status).toBe(200);
    expect(closed.body.status).toBe('closed');
  });

  it('returns 409 CannotClosePeriodWithOpenSubperiods when contained finer-kind period is still open', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const year = await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'year',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
    });
    const month = await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    const res = await postJson<{ error: string; offendingPeriods: string[] }>(
      token,
      `/v1/periods/${year.id}/close`,
      {},
    );
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('CannotClosePeriodWithOpenSubperiods');
    expect(res.body.offendingPeriods).toContain(month.id);
  });

  it('returns 404 when period does not exist', async () => {
    const token = await signTestJwt(USER_A);
    const res = await postJson<{ error: string }>(
      token,
      '/v1/periods/00000000-0000-0000-0000-0000000000bb/close',
      {},
    );
    expect(res.status).toBe(404);
  });
});

describe('POST /v1/periods/:id/lock', () => {
  it('open → CannotLockOpenPeriod (409)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const period = await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    const res = await postJson<{ error: string }>(token, `/v1/periods/${period.id}/lock`, {});
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('CannotLockOpenPeriod');
  });

  it('closed → locked (200)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const period = await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    await postJson(token, `/v1/periods/${period.id}/close`, {});
    const res = await postJson<PeriodResponse>(token, `/v1/periods/${period.id}/lock`, {
      reason: 'audit complete',
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('locked');
    expect(res.body.lockedBy).toBe(USER_A);
  });
});

describe('PATCH /v1/periods/:id/notes', () => {
  it('updates notes on an open period', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const period = await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    const res = await patchJson<PeriodResponse>(token, `/v1/periods/${period.id}/notes`, {
      notes: 'flagged for review',
    });
    expect(res.status).toBe(200);
    expect(res.body.notes).toBe('flagged for review');
  });

  it('updates notes on a locked period (notes are operator annotations)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const period = await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    await postJson(token, `/v1/periods/${period.id}/close`, {});
    await postJson(token, `/v1/periods/${period.id}/lock`, {});
    const res = await patchJson<PeriodResponse>(token, `/v1/periods/${period.id}/notes`, {
      notes: 'amendment after audit',
    });
    expect(res.status).toBe(200);
    expect(res.body.notes).toBe('amendment after audit');
    expect(res.body.status).toBe('locked');
  });

  it('preserves empty-string vs null distinction', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const period = await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    const empty = await patchJson<PeriodResponse>(token, `/v1/periods/${period.id}/notes`, {
      notes: '',
    });
    expect(empty.body.notes).toBe('');
    const cleared = await patchJson<PeriodResponse>(token, `/v1/periods/${period.id}/notes`, {
      notes: null,
    });
    expect(cleared.body.notes).toBeNull();
  });

  it('returns 400 on invalid body shape', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const period = await createPeriodViaApi(token, {
      legalEntityId: le.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    const res = await patchJson<{ error: string }>(token, `/v1/periods/${period.id}/notes`, {
      // Number is not a valid notes value.
      notes: 42,
    });
    expect(res.status).toBe(400);
  });
});

describe('Cross-tenant isolation', () => {
  it('tenant A cannot read tenant B periods', async () => {
    const tokenA = await signTestJwt(USER_A);
    const tokenB = await signTestJwt(USER_B);
    const leB = await seedLegalEntity(TENANT_B, OIB_RAW_A);
    const periodB = await createPeriodViaApi(tokenB, {
      legalEntityId: leB.id,
      periodKind: 'month',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    const res = await app.inject({
      method: 'GET',
      url: `/v1/periods/${periodB.id}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(res.statusCode).toBe(404);
  });
});
