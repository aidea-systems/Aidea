import { type Database, tenants, userTenantAccess, withExplicitTenant } from '@bi/db';
import { legalEntities } from '@bi/financial';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

const TENANT_A = '00000000-0000-0000-0000-00000000c001';
const TENANT_B = '00000000-0000-0000-0000-00000000c002';
const USER_A = '00000000-0000-0000-0000-0000000000c1';
const USER_B = '00000000-0000-0000-0000-0000000000c2';

const OIB_RAW_A = '18683136487';
const OIB_RAW_B = '11111111119';

let app: FastifyInstance;
let serviceDb: Database;
let userDb: Database;
let superuserDb: Database;

async function cleanupTestData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql.raw(`delete from app.accounts where tenant_id in ('${TENANT_A}', '${TENANT_B}')`),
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

async function seedLegalEntity(tenantId: string, oib: string, name = 'Test LE') {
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
    // Insert the matching self-Party so the deferred FK validates.
    await tx.execute(
      sql.raw(
        `insert into app.parties (id, tenant_id, legal_entity_id, type, legal_name, display_name, relationships) values ('${row.basePartyId}', '${tenantId}', '${row.id}', 'self', '${name}', '${name}', '{"is_customer":false,"is_supplier":false,"is_employee":false,"is_tax_authority":false,"is_bank":false,"is_self":true}')`,
      ),
    );
    return row;
  });
}

beforeAll(async () => {
  ({ app, serviceDb, userDb, superuserDb } = await buildTestApp());

  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'Accounts Test Tenant A' },
      { id: TENANT_B, name: 'Accounts Test Tenant B' },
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

async function createAccountViaApi(
  token: string,
  body: Record<string, unknown>,
): Promise<{ id: string; code: string }> {
  const res = await postJson<{ id: string; code: string; error?: string }>(
    token,
    '/v1/accounts',
    body,
  );
  if (res.status !== 201) {
    throw new Error(`createAccountViaApi: status=${res.status} body=${JSON.stringify(res.body)}`);
  }
  return { id: res.body.id, code: res.body.code };
}

describe('GET /v1/accounts — auth boundary', () => {
  it('returns 401 with no Authorization header', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/accounts' });
    expect(res.statusCode).toBe(401);
  });
});

describe('GET /v1/accounts — listing', () => {
  it('returns an empty list for a fresh tenant', async () => {
    const token = await signTestJwt(USER_A);
    const { status, body } = await getJson<{ accounts: unknown[]; nextCursor: string | null }>(
      token,
      '/v1/accounts',
    );
    expect(status).toBe(200);
    expect(body.accounts).toEqual([]);
    expect(body.nextCursor).toBeNull();
  });

  it('returns accounts in code order', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '4100',
      name: 'Sales',
      accountType: 'revenue',
    });
    await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1',
      name: 'Assets',
      accountType: 'asset',
      isPostable: false,
    });
    await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
    });

    const { status, body } = await getJson<{ accounts: { code: string }[] }>(
      token,
      `/v1/accounts?legalEntityId=${le.id}`,
    );
    expect(status).toBe(200);
    expect(body.accounts.map((a) => a.code)).toEqual(['1', '1000', '4100']);
  });

  it('filters by accountType', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
    });
    await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '4100',
      name: 'Sales',
      accountType: 'revenue',
    });

    const res = await getJson<{ accounts: { code: string }[] }>(
      token,
      `/v1/accounts?legalEntityId=${le.id}&accountType=asset`,
    );
    expect(res.body.accounts.map((a) => a.code)).toEqual(['1000']);
  });

  it("filters by parentId='null' for top-level only", async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const parent = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1',
      name: 'Assets',
      accountType: 'asset',
      isPostable: false,
    });
    await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
      parentId: parent.id,
    });

    const topLevel = await getJson<{ accounts: { code: string }[] }>(
      token,
      `/v1/accounts?legalEntityId=${le.id}&parentId=null`,
    );
    expect(topLevel.body.accounts.map((a) => a.code)).toEqual(['1']);

    const children = await getJson<{ accounts: { code: string }[] }>(
      token,
      `/v1/accounts?legalEntityId=${le.id}&parentId=${parent.id}`,
    );
    expect(children.body.accounts.map((a) => a.code)).toEqual(['1000']);
  });

  it('filters by isPostable=false (structural rollups)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1',
      name: 'Assets',
      accountType: 'asset',
      isPostable: false,
    });
    await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
    });

    const res = await getJson<{ accounts: { code: string }[] }>(
      token,
      `/v1/accounts?legalEntityId=${le.id}&isPostable=false`,
    );
    expect(res.body.accounts.map((a) => a.code)).toEqual(['1']);
  });

  it('search by code prefix', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
    });
    await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1020',
      name: 'Bank',
      accountType: 'asset',
    });

    const res = await getJson<{ accounts: { code: string }[] }>(
      token,
      `/v1/accounts?legalEntityId=${le.id}&search=102`,
    );
    expect(res.body.accounts.map((a) => a.code)).toEqual(['1020']);
  });

  it('search by name substring (case-insensitive)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1020',
      name: 'Bank current account',
      accountType: 'asset',
    });

    const res = await getJson<{ accounts: { code: string }[] }>(
      token,
      `/v1/accounts?legalEntityId=${le.id}&search=BANK`,
    );
    expect(res.body.accounts.map((a) => a.code)).toEqual(['1020']);
  });

  it('rejects search shorter than the minimum length with 400', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/accounts?search=a',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: string };
    expect(body.error).toBe('invalid_query');
  });

  it('paginates with cursor across multiple pages', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    for (const code of ['1010', '1020', '1030', '1040', '1050']) {
      await createAccountViaApi(token, {
        legalEntityId: le.id,
        code,
        name: `Acct ${code}`,
        accountType: 'asset',
      });
    }
    const page1 = await getJson<{ accounts: { code: string }[]; nextCursor: string | null }>(
      token,
      `/v1/accounts?legalEntityId=${le.id}&limit=2`,
    );
    expect(page1.body.accounts.map((a) => a.code)).toEqual(['1010', '1020']);
    const cursor1 = page1.body.nextCursor;
    if (cursor1 === null) throw new Error('expected non-null cursor');

    const page2 = await getJson<{ accounts: { code: string }[]; nextCursor: string | null }>(
      token,
      `/v1/accounts?legalEntityId=${le.id}&limit=2&cursor=${encodeURIComponent(cursor1)}`,
    );
    expect(page2.body.accounts.map((a) => a.code)).toEqual(['1030', '1040']);

    const cursor2 = page2.body.nextCursor;
    if (cursor2 === null) throw new Error('expected non-null cursor');
    const page3 = await getJson<{ accounts: { code: string }[]; nextCursor: string | null }>(
      token,
      `/v1/accounts?legalEntityId=${le.id}&limit=2&cursor=${encodeURIComponent(cursor2)}`,
    );
    expect(page3.body.accounts.map((a) => a.code)).toEqual(['1050']);
    expect(page3.body.nextCursor).toBeNull();
  });

  it('isolates listings across tenants (RLS)', async () => {
    const tokenA = await signTestJwt(USER_A);
    const tokenB = await signTestJwt(USER_B);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await createAccountViaApi(tokenA, {
      legalEntityId: le.id,
      code: '1000',
      name: 'A-only',
      accountType: 'asset',
    });

    const fromA = await getJson<{ accounts: unknown[] }>(tokenA, '/v1/accounts');
    expect(fromA.body.accounts).toHaveLength(1);
    const fromB = await getJson<{ accounts: unknown[] }>(tokenB, '/v1/accounts');
    expect(fromB.body.accounts).toHaveLength(0);

    // Sanity: row truly exists in tenant A's view.
    const verify = await withExplicitTenant(userDb, TENANT_A, USER_A, async (tx) => {
      const { accounts } = await import(
        '../../../packages/financial/src/infrastructure/db/tables/accounts.js'
      );
      return tx.select().from(accounts);
    });
    expect(verify).toHaveLength(1);
  });
});

describe('GET /v1/accounts/:id', () => {
  it('returns 200 with the hydrated account', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const acct = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
      currency: 'EUR',
    });

    const { status, body } = await getJson<{
      id: string;
      code: string;
      name: string;
      accountType: string;
      normalBalance: string;
      currency: string | null;
      isActive: boolean;
    }>(token, `/v1/accounts/${acct.id}`);
    expect(status).toBe(200);
    expect(body.id).toBe(acct.id);
    expect(body.code).toBe('1000');
    expect(body.name).toBe('Cash');
    expect(body.accountType).toBe('asset');
    expect(body.normalBalance).toBe('debit');
    expect(body.currency).toBe('EUR');
    expect(body.isActive).toBe(true);
  });

  it('returns 404 for a non-existent UUID', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/accounts/00000000-0000-0000-0000-000000000888',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
    const body = res.json() as { error: string };
    expect(body.error).toBe('account_not_found');
  });

  it('returns 400 for a non-UUID path parameter', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/accounts/not-a-uuid',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('POST /v1/accounts — happy path and derivation', () => {
  it('creates a top-level account and returns 201', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const { status, body } = await postJson<{
      id: string;
      code: string;
      parentId: string | null;
      accountType: string;
      normalBalance: string;
    }>(token, '/v1/accounts', {
      legalEntityId: le.id,
      code: '1',
      name: 'Assets',
      accountType: 'asset',
      isPostable: false,
    });
    expect(status).toBe(201);
    expect(body.code).toBe('1');
    expect(body.parentId).toBeNull();
    expect(body.accountType).toBe('asset');
    expect(body.normalBalance).toBe('debit');
  });

  it('creates a child account with parentId set', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const parent = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1',
      name: 'Assets',
      accountType: 'asset',
      isPostable: false,
    });
    const { status, body } = await postJson<{ parentId: string | null }>(token, '/v1/accounts', {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
      parentId: parent.id,
    });
    expect(status).toBe(201);
    expect(body.parentId).toBe(parent.id);
  });

  it.each([
    ['asset', 'debit'],
    ['liability', 'credit'],
    ['equity', 'credit'],
    ['revenue', 'credit'],
    ['expense', 'debit'],
  ])('accountType=%s yields normalBalance=%s', async (accountType, expectedBalance) => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A, `LE for ${accountType}`);
    const { status, body } = await postJson<{ accountType: string; normalBalance: string }>(
      token,
      '/v1/accounts',
      {
        legalEntityId: le.id,
        code: `code-${accountType}`,
        name: `Test ${accountType}`,
        accountType,
      },
    );
    expect(status).toBe(201);
    expect(body.accountType).toBe(accountType);
    expect(body.normalBalance).toBe(expectedBalance);
  });
});

describe('POST /v1/accounts — validation', () => {
  it('rejects normalBalance in the body (strict schema)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const { status, body } = await postJson<{ error: string }>(token, '/v1/accounts', {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
      normalBalance: 'credit',
    });
    expect(status).toBe(400);
    expect(body.error).toBe('invalid_body');
  });

  it('rejects missing accountType with 400', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const { status } = await postJson<{ error: string }>(token, '/v1/accounts', {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
    });
    expect(status).toBe(400);
  });

  it('rejects unknown accountType with 400', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const { status } = await postJson<{ error: string }>(token, '/v1/accounts', {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'unicorn',
    });
    expect(status).toBe(400);
  });
});

describe('POST /v1/accounts — error mapping', () => {
  it('returns 409 for a duplicate code in the same LegalEntity', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
    });
    const { status, body } = await postJson<{ error: string }>(token, '/v1/accounts', {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash V2',
      accountType: 'asset',
    });
    expect(status).toBe(409);
    expect(body.error).toBe('AccountCodeAlreadyExists');
  });

  it('returns 201 for the same code in a different LegalEntity', async () => {
    const token = await signTestJwt(USER_A);
    const leA = await seedLegalEntity(TENANT_A, OIB_RAW_A, 'LE A');
    const leB = await seedLegalEntity(TENANT_A, OIB_RAW_B, 'LE B');
    await createAccountViaApi(token, {
      legalEntityId: leA.id,
      code: '1000',
      name: 'Cash A',
      accountType: 'asset',
    });
    const { status } = await postJson<{ id: string }>(token, '/v1/accounts', {
      legalEntityId: leB.id,
      code: '1000',
      name: 'Cash B',
      accountType: 'asset',
    });
    expect(status).toBe(201);
  });

  it('returns 404 for a non-existent legalEntityId', async () => {
    const token = await signTestJwt(USER_A);
    const { status, body } = await postJson<{ error: string }>(token, '/v1/accounts', {
      legalEntityId: '00000000-0000-0000-0000-0000000000ff',
      code: '1000',
      name: 'X',
      accountType: 'asset',
    });
    expect(status).toBe(404);
    expect(body.error).toBe('legal_entity_not_found');
  });

  it('returns 404 when parent is in a different LegalEntity', async () => {
    const token = await signTestJwt(USER_A);
    const leA = await seedLegalEntity(TENANT_A, OIB_RAW_A, 'LE A');
    const leB = await seedLegalEntity(TENANT_A, OIB_RAW_B, 'LE B');
    const parentInB = await createAccountViaApi(token, {
      legalEntityId: leB.id,
      code: '1',
      name: 'B Assets',
      accountType: 'asset',
      isPostable: false,
    });
    const { status, body } = await postJson<{ error: string }>(token, '/v1/accounts', {
      legalEntityId: leA.id,
      code: '1000',
      name: 'Cross-LE child',
      accountType: 'asset',
      parentId: parentInB.id,
    });
    expect(status).toBe(404);
    expect(body.error).toBe('ParentAccountInDifferentLegalEntity');
  });

  it('returns 404 when parentId does not exist', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const { status, body } = await postJson<{ error: string }>(token, '/v1/accounts', {
      legalEntityId: le.id,
      code: '1000',
      name: 'Orphan',
      accountType: 'asset',
      parentId: '00000000-0000-0000-0000-0000000000ee',
    });
    expect(status).toBe(404);
    expect(body.error).toBe('ParentAccountNotFound');
  });
});

// ---------------------------------------------------------------------------
// Write endpoints: PATCH, POST /deactivate, POST /reactivate
// ---------------------------------------------------------------------------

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

describe('PATCH /v1/accounts/:id', () => {
  it('updates name and returns 200 with the new state', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const acct = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
    });
    const { status, body } = await patchJson<{ name: string; description: string | null }>(
      token,
      `/v1/accounts/${acct.id}`,
      { name: 'Renamed Cash' },
    );
    expect(status).toBe(200);
    expect(body.name).toBe('Renamed Cash');
  });

  it('updates name, description, metadata together', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const acct = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
    });
    const { status, body } = await patchJson<{
      name: string;
      description: string | null;
      metadata: Record<string, unknown>;
    }>(token, `/v1/accounts/${acct.id}`, {
      name: 'New',
      description: 'desc',
      metadata: { lob: 'coffee' },
    });
    expect(status).toBe(200);
    expect(body.name).toBe('New');
    expect(body.description).toBe('desc');
    expect(body.metadata).toEqual({ lob: 'coffee' });
  });

  it('empty body is a 200 no-op', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const acct = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
    });
    const { status, body } = await patchJson<{ name: string }>(
      token,
      `/v1/accounts/${acct.id}`,
      {},
    );
    expect(status).toBe(200);
    expect(body.name).toBe('Cash');
  });

  it('rejects PATCH on inactive Account with 409', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const acct = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
    });
    const deact = await app.inject({
      method: 'POST',
      url: `/v1/accounts/${acct.id}/deactivate`,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: {},
    });
    expect(deact.statusCode).toBe(200);

    const { status, body } = await patchJson<{ error: string }>(token, `/v1/accounts/${acct.id}`, {
      name: 'try edit',
    });
    expect(status).toBe(409);
    expect(body.error).toBe('CannotUpdateInactiveAccount');
  });

  it('returns 404 for non-existent id', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'PATCH',
      url: '/v1/accounts/00000000-0000-0000-0000-000000000099',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: { name: 'X' },
    });
    expect(res.statusCode).toBe(404);
    const body = res.json() as { error: string };
    expect(body.error).toBe('account_not_found');
  });

  it('returns 400 for invalid path id', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'PATCH',
      url: '/v1/accounts/not-a-uuid',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: {},
    });
    expect(res.statusCode).toBe(400);
  });

  it('description=null replaces an existing value (replace-not-merge)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const acct = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
      description: 'initial',
    });
    const set = await patchJson<{ description: string | null }>(token, `/v1/accounts/${acct.id}`, {
      description: 'updated',
    });
    expect(set.body.description).toBe('updated');

    const cleared = await patchJson<{ description: string | null }>(
      token,
      `/v1/accounts/${acct.id}`,
      { description: null },
    );
    expect(cleared.body.description).toBeNull();
  });

  it('strict schema rejects unknown fields (e.g., code) with 400', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const acct = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
    });
    const { status, body } = await patchJson<{ error: string }>(token, `/v1/accounts/${acct.id}`, {
      code: 'CHANGED',
    });
    expect(status).toBe(400);
    expect(body.error).toBe('invalid_body');
  });
});

describe('POST /v1/accounts/:id/deactivate', () => {
  it('happy path: 200, isActive=false, deactivatedAt set, lifecycle history populated', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const acct = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
    });
    const { status, body } = await postJson<{
      isActive: boolean;
      deactivatedAt: string | null;
      metadata: { lifecycle_history: { event: string; reason: string | null }[] };
    }>(token, `/v1/accounts/${acct.id}/deactivate`, { reason: 'closed FY' });
    expect(status).toBe(200);
    expect(body.isActive).toBe(false);
    expect(body.deactivatedAt).not.toBeNull();
    expect(body.metadata.lifecycle_history).toHaveLength(1);
    expect(body.metadata.lifecycle_history[0]?.reason).toBe('closed FY');
  });

  it('idempotent on already-inactive', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const acct = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
    });
    const first = await postJson<{ isActive: boolean }>(
      token,
      `/v1/accounts/${acct.id}/deactivate`,
      {},
    );
    expect(first.status).toBe(200);
    const second = await postJson<{ isActive: boolean }>(
      token,
      `/v1/accounts/${acct.id}/deactivate`,
      {},
    );
    expect(second.status).toBe(200);
    expect(second.body.isActive).toBe(false);
  });

  it('returns 404 for non-existent id', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'POST',
      url: '/v1/accounts/00000000-0000-0000-0000-0000000000aa/deactivate',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: {},
    });
    expect(res.statusCode).toBe(404);
  });

  it('cascade-not-applied: deactivating a parent leaves children active', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const parent = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1',
      name: 'Assets',
      accountType: 'asset',
      isPostable: false,
    });
    const child = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
      parentId: parent.id,
    });

    const deact = await postJson<{ isActive: boolean }>(
      token,
      `/v1/accounts/${parent.id}/deactivate`,
      {},
    );
    expect(deact.body.isActive).toBe(false);

    const childRes = await app.inject({
      method: 'GET',
      url: `/v1/accounts/${child.id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(childRes.statusCode).toBe(200);
    const childBody = childRes.json() as { isActive: boolean; deactivatedAt: string | null };
    expect(childBody.isActive).toBe(true);
    expect(childBody.deactivatedAt).toBeNull();
  });
});

describe('POST /v1/accounts/:id/reactivate', () => {
  it('happy path after deactivate', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const acct = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
    });
    await postJson(token, `/v1/accounts/${acct.id}/deactivate`, {});

    const { status, body } = await postJson<{
      isActive: boolean;
      deactivatedAt: string | null;
    }>(token, `/v1/accounts/${acct.id}/reactivate`, { reason: 'reopened' });
    expect(status).toBe(200);
    expect(body.isActive).toBe(true);
    expect(body.deactivatedAt).toBeNull();
  });

  it('idempotent on already-active', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const acct = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1000',
      name: 'Cash',
      accountType: 'asset',
    });
    const r = await postJson<{ isActive: boolean }>(
      token,
      `/v1/accounts/${acct.id}/reactivate`,
      {},
    );
    expect(r.status).toBe(200);
    expect(r.body.isActive).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Tree-aware read endpoints + import POST
// ---------------------------------------------------------------------------

/**
 * Build a small three-level tree under one LE for the tree-endpoint
 * tests. Returns the LE plus a code→id map.
 */
async function buildHttpTree(token: string, oib = OIB_RAW_A) {
  const le = await seedLegalEntity(TENANT_A, oib);
  const byCode = new Map<string, string>();

  async function ins(
    code: string,
    parentCode: string | null,
    isPostable: boolean,
  ): Promise<string> {
    const parent = parentCode === null ? undefined : byCode.get(parentCode);
    if (parentCode !== null && parent === undefined) {
      throw new Error(`buildHttpTree: parent ${parentCode} not yet inserted`);
    }
    const a = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code,
      name: `Acct ${code}`,
      accountType: 'asset',
      isPostable,
      ...(parent !== undefined ? { parentId: parent } : {}),
    });
    byCode.set(code, a.id);
    return a.id;
  }

  await ins('1', null, false);
  await ins('10', '1', false);
  await ins('11', '1', false);
  await ins('100', '10', true);
  await ins('101', '10', true);
  await ins('110', '11', true);
  await ins('111', '11', true);

  return { le, byCode };
}

describe('GET /v1/accounts/:id/descendants', () => {
  it('returns empty for a leaf', async () => {
    const token = await signTestJwt(USER_A);
    const { byCode } = await buildHttpTree(token);
    const leafId = byCode.get('100');
    if (!leafId) throw new Error('fixture');
    const { status, body } = await getJson<{ accounts: { code: string }[] }>(
      token,
      `/v1/accounts/${leafId}/descendants`,
    );
    expect(status).toBe(200);
    expect(body.accounts).toEqual([]);
  });

  it('returns 6 descendants of root, ordered by depth then code', async () => {
    const token = await signTestJwt(USER_A);
    const { byCode } = await buildHttpTree(token);
    const rootId = byCode.get('1');
    if (!rootId) throw new Error('fixture');
    const { status, body } = await getJson<{ accounts: { code: string }[] }>(
      token,
      `/v1/accounts/${rootId}/descendants`,
    );
    expect(status).toBe(200);
    expect(body.accounts.map((a) => a.code)).toEqual(['10', '11', '100', '101', '110', '111']);
  });

  it('returns 404 for a non-existent root', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/accounts/00000000-0000-0000-0000-000000000777/descendants',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
  });

  it('cross-tenant: hides the tree under a different tenant', async () => {
    const tokenA = await signTestJwt(USER_A);
    const tokenB = await signTestJwt(USER_B);
    const { byCode } = await buildHttpTree(tokenA);
    const rootId = byCode.get('1');
    if (!rootId) throw new Error('fixture');
    const res = await app.inject({
      method: 'GET',
      url: `/v1/accounts/${rootId}/descendants`,
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('GET /v1/accounts/:id/ancestors', () => {
  it('returns empty for a top-level account', async () => {
    const token = await signTestJwt(USER_A);
    const { byCode } = await buildHttpTree(token);
    const rootId = byCode.get('1');
    if (!rootId) throw new Error('fixture');
    const { body } = await getJson<{ accounts: { code: string }[] }>(
      token,
      `/v1/accounts/${rootId}/ancestors`,
    );
    expect(body.accounts).toEqual([]);
  });

  it('returns parent-up-to-root for a leaf', async () => {
    const token = await signTestJwt(USER_A);
    const { byCode } = await buildHttpTree(token);
    const leafId = byCode.get('100');
    if (!leafId) throw new Error('fixture');
    const { body } = await getJson<{ accounts: { code: string }[] }>(
      token,
      `/v1/accounts/${leafId}/ancestors`,
    );
    expect(body.accounts.map((a) => a.code)).toEqual(['10', '1']);
  });
});

describe('GET /v1/accounts/:id/subtree', () => {
  it('returns single-element array for a leaf', async () => {
    const token = await signTestJwt(USER_A);
    const { byCode } = await buildHttpTree(token);
    const leafId = byCode.get('100');
    if (!leafId) throw new Error('fixture');
    const { body } = await getJson<{ accounts: { code: string }[] }>(
      token,
      `/v1/accounts/${leafId}/subtree`,
    );
    expect(body.accounts.map((a) => a.code)).toEqual(['100']);
  });

  it('returns root plus all descendants', async () => {
    const token = await signTestJwt(USER_A);
    const { byCode } = await buildHttpTree(token);
    const rootId = byCode.get('1');
    if (!rootId) throw new Error('fixture');
    const { body } = await getJson<{ accounts: { code: string }[] }>(
      token,
      `/v1/accounts/${rootId}/subtree`,
    );
    expect(body.accounts.map((a) => a.code)).toEqual(['1', '10', '11', '100', '101', '110', '111']);
  });

  it('returns 404 for non-existent root', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/accounts/00000000-0000-0000-0000-000000000888/subtree',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('POST /v1/accounts/import', () => {
  const SAMPLE_BODY = (legalEntityId: string) => ({
    legalEntityId,
    accounts: [
      { code: '1', name: 'Assets', accountType: 'asset', isPostable: false, parent: null },
      { code: '1000', name: 'Cash', accountType: 'asset', isPostable: true, parent: '1' },
      { code: '4', name: 'Revenue', accountType: 'revenue', isPostable: false, parent: null },
      { code: '4100', name: 'Sales', accountType: 'revenue', isPostable: true, parent: '4' },
    ],
  });

  it('happy path: 201 with { created: total, skipped: 0 }', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const { status, body } = await postJson<{
      created: number;
      skipped: number;
      total: number;
    }>(token, '/v1/accounts/import', SAMPLE_BODY(le.id));
    expect(status).toBe(201);
    expect(body.created).toBe(4);
    expect(body.skipped).toBe(0);
    expect(body.total).toBe(4);
  });

  it('idempotent rerun: 201 with { created: 0, skipped: total }', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await postJson(token, '/v1/accounts/import', SAMPLE_BODY(le.id));
    const { status, body } = await postJson<{
      created: number;
      skipped: number;
    }>(token, '/v1/accounts/import', SAMPLE_BODY(le.id));
    expect(status).toBe(201);
    expect(body.created).toBe(0);
    expect(body.skipped).toBe(4);
  });

  it('400 ParentCodeNotInImport when input references missing parent', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const { status, body } = await postJson<{ error: string }>(token, '/v1/accounts/import', {
      legalEntityId: le.id,
      accounts: [
        { code: 'C', name: 'Orphan', accountType: 'asset', isPostable: true, parent: 'GHOST' },
      ],
    });
    expect(status).toBe(400);
    expect(body.error).toBe('ParentCodeNotInImport');
  });

  it('400 CycleDetected for cyclic input', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const { status, body } = await postJson<{ error: string }>(token, '/v1/accounts/import', {
      legalEntityId: le.id,
      accounts: [
        { code: 'A', name: 'A', accountType: 'asset', isPostable: false, parent: 'B' },
        { code: 'B', name: 'B', accountType: 'asset', isPostable: false, parent: 'A' },
      ],
    });
    expect(status).toBe(400);
    expect(body.error).toBe('CycleDetected');
  });

  it('400 DuplicateCodeInImport for duplicate codes', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const { status, body } = await postJson<{ error: string }>(token, '/v1/accounts/import', {
      legalEntityId: le.id,
      accounts: [
        { code: '1', name: 'A', accountType: 'asset', isPostable: false, parent: null },
        { code: '1', name: 'B', accountType: 'asset', isPostable: false, parent: null },
      ],
    });
    expect(status).toBe(400);
    expect(body.error).toBe('DuplicateCodeInImport');
  });

  it('404 for non-existent legalEntityId', async () => {
    const token = await signTestJwt(USER_A);
    const { status, body } = await postJson<{ error: string }>(token, '/v1/accounts/import', {
      legalEntityId: '00000000-0000-0000-0000-0000000000fa',
      accounts: SAMPLE_BODY('').accounts,
    });
    expect(status).toBe(404);
    expect(body.error).toBe('legal_entity_not_found');
  });

  it('cross-tenant LegalEntity: 404 (RLS hides it)', async () => {
    const tokenB = await signTestJwt(USER_B);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const { status, body } = await postJson<{ error: string }>(
      tokenB,
      '/v1/accounts/import',
      SAMPLE_BODY(le.id),
    );
    expect(status).toBe(404);
    expect(body.error).toBe('legal_entity_not_found');
  });
});
