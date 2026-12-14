import { type Database, tenants, userTenantAccess } from '@bi/db';
import { legalEntities } from '@bi/financial';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

const TENANT_A = '00000000-0000-0000-0000-00000000d001';
const TENANT_B = '00000000-0000-0000-0000-00000000d002';
const USER_A = '00000000-0000-0000-0000-0000000000d1';
const USER_B = '00000000-0000-0000-0000-0000000000d2';

const OIB_RAW_A = '18683136487';
const OIB_RAW_B = '12345678903';

const IBAN_HR = 'HR1210010051863000160';
const IBAN_DE = 'DE89370400440532013000';
const IBAN_GB = 'GB82WEST12345698765432';

let app: FastifyInstance;
let serviceDb: Database;
let userDb: Database;
let superuserDb: Database;

async function cleanupTestData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql.raw(`delete from app.bank_accounts where tenant_id in ('${TENANT_A}', '${TENANT_B}')`),
    );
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
      { id: TENANT_A, name: 'BankAccounts Test Tenant A' },
      { id: TENANT_B, name: 'BankAccounts Test Tenant B' },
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

async function createBankAccountViaApi(
  token: string,
  body: Record<string, unknown>,
): Promise<{ id: string; iban: string }> {
  const res = await postJson<{ id: string; iban: string; error?: string }>(
    token,
    '/v1/bank-accounts',
    body,
  );
  if (res.status !== 201) {
    throw new Error(
      `createBankAccountViaApi: status=${res.status} body=${JSON.stringify(res.body)}`,
    );
  }
  return { id: res.body.id, iban: res.body.iban };
}

async function createAccountViaApi(
  token: string,
  body: Record<string, unknown>,
): Promise<{ id: string }> {
  const res = await postJson<{ id: string; error?: string }>(token, '/v1/accounts', body);
  if (res.status !== 201) {
    throw new Error(`createAccountViaApi: status=${res.status} body=${JSON.stringify(res.body)}`);
  }
  return { id: res.body.id };
}

// -----------------------------------------------------------------------------
// Auth boundary
// -----------------------------------------------------------------------------

describe('GET /v1/bank-accounts — auth boundary', () => {
  it('returns 401 with no Authorization header', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/bank-accounts' });
    expect(res.statusCode).toBe(401);
  });
});

// -----------------------------------------------------------------------------
// GET listing
// -----------------------------------------------------------------------------

describe('GET /v1/bank-accounts — listing', () => {
  it('returns empty list for fresh tenant', async () => {
    const token = await signTestJwt(USER_A);
    const { status, body } = await getJson<{ bankAccounts: unknown[]; nextCursor: string | null }>(
      token,
      '/v1/bank-accounts',
    );
    expect(status).toBe(200);
    expect(body.bankAccounts).toEqual([]);
    expect(body.nextCursor).toBeNull();
  });

  it('returns bank accounts in IBAN order, supports filter and search', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await createBankAccountViaApi(token, {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_GB,
      bankName: 'Westminster',
      currency: 'GBP',
    });
    await createBankAccountViaApi(token, {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_DE,
      bankName: 'Deutsche',
      currency: 'EUR',
    });
    await createBankAccountViaApi(token, {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_HR,
      bankName: 'PBZ',
      currency: 'EUR',
    });

    const all = await getJson<{ bankAccounts: { iban: string }[] }>(token, '/v1/bank-accounts');
    expect(all.body.bankAccounts.map((b) => b.iban)).toEqual([IBAN_DE, IBAN_GB, IBAN_HR]);

    const eurOnly = await getJson<{ bankAccounts: { iban: string }[] }>(
      token,
      '/v1/bank-accounts?currency=EUR',
    );
    expect(eurOnly.body.bankAccounts.map((b) => b.iban)).toEqual([IBAN_DE, IBAN_HR]);

    const searchPbz = await getJson<{ bankAccounts: { iban: string }[] }>(
      token,
      '/v1/bank-accounts?search=PBZ',
    );
    expect(searchPbz.body.bankAccounts.map((b) => b.iban)).toEqual([IBAN_HR]);
  });

  it('cursor paginates', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await createBankAccountViaApi(token, {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_DE,
      bankName: 'Deutsche',
      currency: 'EUR',
    });
    await createBankAccountViaApi(token, {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_GB,
      bankName: 'Westminster',
      currency: 'GBP',
    });
    await createBankAccountViaApi(token, {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_HR,
      bankName: 'PBZ',
      currency: 'EUR',
    });
    const page1 = await getJson<{
      bankAccounts: { iban: string }[];
      nextCursor: string | null;
    }>(token, '/v1/bank-accounts?limit=2');
    expect(page1.body.bankAccounts.map((b) => b.iban)).toEqual([IBAN_DE, IBAN_GB]);
    expect(page1.body.nextCursor).not.toBeNull();

    const page2 = await getJson<{
      bankAccounts: { iban: string }[];
      nextCursor: string | null;
    }>(token, `/v1/bank-accounts?limit=2&cursor=${page1.body.nextCursor}`);
    expect(page2.body.bankAccounts.map((b) => b.iban)).toEqual([IBAN_HR]);
    expect(page2.body.nextCursor).toBeNull();
  });

  it('cross-tenant rows are invisible (RLS)', async () => {
    const token = await signTestJwt(USER_A);
    const tokenB = await signTestJwt(USER_B);
    const leA = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await seedLegalEntity(TENANT_B, OIB_RAW_B);
    await createBankAccountViaApi(token, {
      legalEntityId: leA.id,
      partyId: leA.basePartyId,
      iban: IBAN_HR,
      bankName: 'PBZ',
      currency: 'EUR',
    });
    const tenantBView = await getJson<{ bankAccounts: unknown[] }>(tokenB, '/v1/bank-accounts');
    expect(tenantBView.body.bankAccounts).toEqual([]);
  });
});

// -----------------------------------------------------------------------------
// GET single
// -----------------------------------------------------------------------------

describe('GET /v1/bank-accounts/:id', () => {
  it('returns 200 with serialized entity', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const ba = await createBankAccountViaApi(token, {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_HR,
      bankName: 'PBZ',
      currency: 'EUR',
    });
    const { status, body } = await getJson<{ id: string; openingBalance: number }>(
      token,
      `/v1/bank-accounts/${ba.id}`,
    );
    expect(status).toBe(200);
    expect(body.id).toBe(ba.id);
    expect(body.openingBalance).toBe(0);
  });

  it('returns 404 for missing id', async () => {
    const token = await signTestJwt(USER_A);
    const { status } = await getJson(
      token,
      '/v1/bank-accounts/00000000-0000-0000-0000-000000000aaa',
    );
    expect(status).toBe(404);
  });

  it('returns 400 for malformed UUID', async () => {
    const token = await signTestJwt(USER_A);
    const { status } = await getJson(token, '/v1/bank-accounts/not-a-uuid');
    expect(status).toBe(400);
  });
});

// -----------------------------------------------------------------------------
// POST
// -----------------------------------------------------------------------------

describe('POST /v1/bank-accounts', () => {
  it('creates with minimal body and 201', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const { status, body } = await postJson<{
      id: string;
      iban: string;
      openingBalance: number;
      adapterConfig: Record<string, unknown>;
    }>(token, '/v1/bank-accounts', {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_HR,
      bankName: 'PBZ',
      currency: 'EUR',
    });
    expect(status).toBe(201);
    expect(body.iban).toBe(IBAN_HR);
    expect(body.openingBalance).toBe(0);
    expect(body.adapterConfig).toEqual({});
  });

  it('canonicalizes IBAN with spaces and lowercase', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const { status, body } = await postJson<{ iban: string }>(token, '/v1/bank-accounts', {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: 'hr12 1001 0051 8630 0016 0',
      bankName: 'PBZ',
      currency: 'EUR',
    });
    expect(status).toBe(201);
    expect(body.iban).toBe(IBAN_HR);
  });

  it('rejects malformed IBAN with 400', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const { status, body } = await postJson<{ error: string }>(token, '/v1/bank-accounts', {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: 'NOT-AN-IBAN',
      bankName: 'X',
      currency: 'EUR',
    });
    expect(status).toBe(400);
    expect(body.error).toBe('invalid_iban');
  });

  it('rejects bad LE id with 404', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const { status, body } = await postJson<{ error: string }>(token, '/v1/bank-accounts', {
      legalEntityId: '00000000-0000-0000-0000-000000000999',
      partyId: le.basePartyId,
      iban: IBAN_HR,
      bankName: 'X',
      currency: 'EUR',
    });
    expect(status).toBe(404);
    expect(body.error).toBe('legal_entity_not_found');
  });

  it('returns 409 BankAccountIbanAlreadyExists on duplicate within tenant', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await createBankAccountViaApi(token, {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_HR,
      bankName: 'PBZ',
      currency: 'EUR',
    });
    const { status, body } = await postJson<{ kind: string }>(token, '/v1/bank-accounts', {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_HR,
      bankName: 'X',
      currency: 'EUR',
    });
    expect(status).toBe(409);
    expect(body.kind).toBe('BankAccountIbanAlreadyExists');
  });

  it('returns 409 LinkedAccountCurrencyMismatch when account/bank currencies differ', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const account = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1020',
      name: 'Žiro',
      accountType: 'asset',
      currency: 'EUR',
    });
    const { status, body } = await postJson<{ kind: string }>(token, '/v1/bank-accounts', {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_HR,
      bankName: 'X',
      currency: 'USD',
      linkedAccountId: account.id,
    });
    expect(status).toBe(409);
    expect(body.kind).toBe('LinkedAccountCurrencyMismatch');
  });

  it('rejects unknown body fields with 400', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const { status } = await postJson(token, '/v1/bank-accounts', {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_HR,
      bankName: 'X',
      currency: 'EUR',
      randomField: 'nope',
    });
    expect(status).toBe(400);
  });
});

// -----------------------------------------------------------------------------
// PATCH
// -----------------------------------------------------------------------------

describe('PATCH /v1/bank-accounts/:id', () => {
  it('updates bankName + swift', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const ba = await createBankAccountViaApi(token, {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_HR,
      bankName: 'PBZ',
      currency: 'EUR',
    });
    const { status, body } = await patchJson<{ bankName: string; swift: string }>(
      token,
      `/v1/bank-accounts/${ba.id}`,
      { bankName: 'PBZ Renamed', swift: 'PBZGHR2X' },
    );
    expect(status).toBe(200);
    expect(body.bankName).toBe('PBZ Renamed');
    expect(body.swift).toBe('PBZGHR2X');
  });

  it('null → set linkedAccountId is allowed', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const account = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1020',
      name: 'Žiro',
      accountType: 'asset',
      currency: 'EUR',
    });
    const ba = await createBankAccountViaApi(token, {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_HR,
      bankName: 'PBZ',
      currency: 'EUR',
    });
    const { status, body } = await patchJson<{ linkedAccountId: string }>(
      token,
      `/v1/bank-accounts/${ba.id}`,
      { linkedAccountId: account.id },
    );
    expect(status).toBe(200);
    expect(body.linkedAccountId).toBe(account.id);
  });

  it('returns 409 LinkedAccountAlreadySet on rebind attempt', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const a1 = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1020',
      name: 'Žiro',
      accountType: 'asset',
      currency: 'EUR',
    });
    const a2 = await createAccountViaApi(token, {
      legalEntityId: le.id,
      code: '1021',
      name: 'Other',
      accountType: 'asset',
      currency: 'EUR',
    });
    const ba = await createBankAccountViaApi(token, {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_HR,
      bankName: 'PBZ',
      currency: 'EUR',
      linkedAccountId: a1.id,
    });
    const { status, body } = await patchJson<{ kind: string }>(
      token,
      `/v1/bank-accounts/${ba.id}`,
      { linkedAccountId: a2.id },
    );
    expect(status).toBe(409);
    expect(body.kind).toBe('LinkedAccountAlreadySet');
  });

  it('empty body returns current state (idempotent)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const ba = await createBankAccountViaApi(token, {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_HR,
      bankName: 'PBZ',
      currency: 'EUR',
    });
    const { status } = await patchJson(token, `/v1/bank-accounts/${ba.id}`, {});
    expect(status).toBe(200);
  });
});

// -----------------------------------------------------------------------------
// Lifecycle
// -----------------------------------------------------------------------------

describe('POST /v1/bank-accounts/:id/{deactivate,reactivate}', () => {
  it('deactivate then reactivate round-trip', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const ba = await createBankAccountViaApi(token, {
      legalEntityId: le.id,
      partyId: le.basePartyId,
      iban: IBAN_HR,
      bankName: 'PBZ',
      currency: 'EUR',
    });

    const dr = await postJson<{ isActive: boolean }>(
      token,
      `/v1/bank-accounts/${ba.id}/deactivate`,
      { reason: 'closed' },
    );
    expect(dr.status).toBe(200);
    expect(dr.body.isActive).toBe(false);

    const rr = await postJson<{ isActive: boolean }>(
      token,
      `/v1/bank-accounts/${ba.id}/reactivate`,
      {},
    );
    expect(rr.status).toBe(200);
    expect(rr.body.isActive).toBe(true);
  });

  it('404 on missing id', async () => {
    const token = await signTestJwt(USER_A);
    const { status, body } = await postJson<{ error: string }>(
      token,
      '/v1/bank-accounts/00000000-0000-0000-0000-000000000aaa/deactivate',
      {},
    );
    expect(status).toBe(404);
    expect(body.error).toBe('bank_account_not_found');
  });
});
