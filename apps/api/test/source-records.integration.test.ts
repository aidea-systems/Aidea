import { type Database, tenants, userTenantAccess } from '@bi/db';
import { legalEntities } from '@bi/financial';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

const TENANT_A = '00000000-0000-0000-0000-00000000f001';
const TENANT_B = '00000000-0000-0000-0000-00000000f002';
const USER_A = '00000000-0000-0000-0000-0000000000f1';
const USER_B = '00000000-0000-0000-0000-0000000000f2';

const OIB_RAW_A = '18683136487';
const OIB_RAW_B = '11111111119';

let app: FastifyInstance;
let serviceDb: Database;
let userDb: Database;
let superuserDb: Database;

async function cleanupTestData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql.raw(`delete from app.source_records where tenant_id in ('${TENANT_A}', '${TENANT_B}')`),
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

async function seedLegalEntity(tenantId: string, oib: string, name = 'SourceRecord API LE') {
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
      { id: TENANT_A, name: 'SourceRecords Test Tenant A' },
      { id: TENANT_B, name: 'SourceRecords Test Tenant B' },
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
  payload: unknown,
): Promise<{ status: number; body: T }> {
  const res = await app.inject({
    method: 'POST',
    url,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    payload: payload as never,
  });
  return { status: res.statusCode, body: res.json() as T };
}

async function patchJson<T>(
  token: string,
  url: string,
  payload: unknown,
): Promise<{ status: number; body: T }> {
  const res = await app.inject({
    method: 'PATCH',
    url,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    payload: payload as never,
  });
  return { status: res.statusCode, body: res.json() as T };
}

type SourceRecordResponse = {
  id: string;
  legalEntityId: string;
  sourceSystem: string;
  sourceRecordType: string;
  externalId: string;
  receivedAt: string;
  sourceTimestamp: string | null;
  rawPayload: unknown;
  payloadHash: string;
  normalizedData: unknown | null;
  processingErrors: unknown[];
  processedAt: string | null;
  notes: string | null;
  metadata: Record<string, unknown>;
  createdBy: string;
};

describe('Auth boundary', () => {
  it('returns 401 without Authorization header', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/source-records' });
    expect(res.statusCode).toBe(401);
  });
});

describe('POST /v1/source-records/manual', () => {
  it('ingests an object payload (201)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const res = await postJson<SourceRecordResponse>(token, '/v1/source-records/manual', {
      legalEntityId: le.id,
      sourceRecordType: 'bank_transaction',
      externalId: 'EXT-OBJ',
      rawPayload: { vendor: 'Acme', amount: 100 },
    });
    expect(res.status).toBe(201);
    expect(res.body.sourceSystem).toBe('manual_entry');
    expect(res.body.payloadHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(res.body.processingErrors).toEqual([]);
    expect(res.body.createdBy).toBe(USER_A);
    expect(res.body.processedAt).toBe(res.body.receivedAt);
  });

  it.each([
    ['array', [{ sku: 'A' }, { sku: 'B' }]],
    ['string', 'plain text'],
    ['number', 42],
    ['boolean', true],
    ['null', null],
  ])('ingests %s payload', async (label, payload) => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const res = await postJson<SourceRecordResponse>(token, '/v1/source-records/manual', {
      legalEntityId: le.id,
      sourceRecordType: 'manual_note',
      externalId: `EXT-${label}`,
      rawPayload: payload,
    });
    expect(res.status).toBe(201);
  });

  it('rejects malformed sourceRecordType (400)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const res = await postJson<{ error: string }>(token, '/v1/source-records/manual', {
      legalEntityId: le.id,
      sourceRecordType: 'BankTransaction', // mixed case
      externalId: 'X',
      rawPayload: {},
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_body');
  });

  it('rejects malformed legalEntityId (400)', async () => {
    const token = await signTestJwt(USER_A);
    const res = await postJson<{ error: string }>(token, '/v1/source-records/manual', {
      legalEntityId: 'not-a-uuid',
      sourceRecordType: 'bank_transaction',
      externalId: 'X',
      rawPayload: {},
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_legal_entity_id');
  });

  it('rejects unknown body keys (sourceSystem etc.) with 400 strict', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const res = await postJson<{ error: string }>(token, '/v1/source-records/manual', {
      legalEntityId: le.id,
      sourceRecordType: 'bank_transaction',
      externalId: 'X',
      rawPayload: {},
      sourceSystem: 'erste_bank',
    });
    expect(res.status).toBe(400);
  });

  it('returns 404 legal_entity_not_found for unknown LE', async () => {
    const token = await signTestJwt(USER_A);
    const res = await postJson<{ error: string }>(token, '/v1/source-records/manual', {
      legalEntityId: '00000000-0000-0000-0000-0000000000ff',
      sourceRecordType: 'bank_transaction',
      externalId: 'X',
      rawPayload: {},
    });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('legal_entity_not_found');
  });

  it('returns 409 DuplicateExternalId on second ingest with same external_id', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const ok = await postJson(token, '/v1/source-records/manual', {
      legalEntityId: le.id,
      sourceRecordType: 'bank_transaction',
      externalId: 'DUP',
      rawPayload: { x: 1 },
    });
    expect(ok.status).toBe(201);
    const dup = await postJson<{ error: string }>(token, '/v1/source-records/manual', {
      legalEntityId: le.id,
      sourceRecordType: 'bank_transaction',
      externalId: 'DUP',
      rawPayload: { x: 2 },
    });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe('DuplicateExternalId');
  });
});

describe('GET /v1/source-records', () => {
  it('paginates forward with cursor on (received_at, id)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    for (let i = 0; i < 5; i += 1) {
      const r = await postJson<SourceRecordResponse>(token, '/v1/source-records/manual', {
        legalEntityId: le.id,
        sourceRecordType: 'bank_transaction',
        externalId: `E-${i}`,
        rawPayload: { i },
      });
      expect(r.status).toBe(201);
    }
    const page1 = await getJson<{
      sourceRecords: SourceRecordResponse[];
      nextCursor: string | null;
    }>(token, '/v1/source-records?limit=2');
    expect(page1.body.sourceRecords).toHaveLength(2);
    expect(page1.body.nextCursor).not.toBeNull();
    const page2 = await getJson<{
      sourceRecords: SourceRecordResponse[];
      nextCursor: string | null;
    }>(token, `/v1/source-records?limit=2&cursor=${page1.body.nextCursor}`);
    expect(page2.body.sourceRecords).toHaveLength(2);
    const ids1 = page1.body.sourceRecords.map((r) => r.id);
    const ids2 = page2.body.sourceRecords.map((r) => r.id);
    expect(ids1.some((id) => ids2.includes(id))).toBe(false);
  });

  it('filters by ?payloadHash to find duplicates', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const a = await postJson<SourceRecordResponse>(token, '/v1/source-records/manual', {
      legalEntityId: le.id,
      sourceRecordType: 'bank_transaction',
      externalId: 'A',
      rawPayload: { same: 1 },
    });
    const b = await postJson<SourceRecordResponse>(token, '/v1/source-records/manual', {
      legalEntityId: le.id,
      sourceRecordType: 'bank_transaction',
      externalId: 'B',
      rawPayload: { same: 1 },
    });
    expect(a.body.payloadHash).toBe(b.body.payloadHash);
    const list = await getJson<{ sourceRecords: SourceRecordResponse[] }>(
      token,
      `/v1/source-records?payloadHash=${a.body.payloadHash}`,
    );
    expect(list.body.sourceRecords).toHaveLength(2);
  });

  it('accepts ?sourceSystem=manual_entry; rejects malformed sourceRecordType', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await postJson(token, '/v1/source-records/manual', {
      legalEntityId: le.id,
      sourceRecordType: 'bank_transaction',
      externalId: 'X',
      rawPayload: {},
    });

    const ok = await getJson<{ sourceRecords: SourceRecordResponse[] }>(
      token,
      '/v1/source-records?sourceSystem=manual_entry',
    );
    expect(ok.status).toBe(200);
    expect(ok.body.sourceRecords).toHaveLength(1);

    const bad = await getJson<{ error: string }>(
      token,
      '/v1/source-records?sourceRecordType=BadValue',
    );
    expect(bad.status).toBe(400);
  });

  it('filters by receivedAfter / receivedBefore', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await postJson(token, '/v1/source-records/manual', {
      legalEntityId: le.id,
      sourceRecordType: 'bank_transaction',
      externalId: 'X',
      rawPayload: {},
    });
    const future = '2099-01-01T00:00:00.000Z';
    const list = await getJson<{ sourceRecords: SourceRecordResponse[] }>(
      token,
      `/v1/source-records?receivedAfter=${future}`,
    );
    expect(list.body.sourceRecords).toHaveLength(0);
  });
});

describe('GET /v1/source-records/:id', () => {
  it('200 for own tenant; 404 for cross-tenant (RLS)', async () => {
    const tokenA = await signTestJwt(USER_A);
    const tokenB = await signTestJwt(USER_B);
    const leA = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await seedLegalEntity(TENANT_B, OIB_RAW_B, 'Tenant B LE');

    const ingest = await postJson<SourceRecordResponse>(tokenA, '/v1/source-records/manual', {
      legalEntityId: leA.id,
      sourceRecordType: 'bank_transaction',
      externalId: 'XTID',
      rawPayload: { x: 1 },
    });
    expect(ingest.status).toBe(201);

    const own = await getJson<SourceRecordResponse>(tokenA, `/v1/source-records/${ingest.body.id}`);
    expect(own.status).toBe(200);

    const cross = await getJson<{ error: string }>(tokenB, `/v1/source-records/${ingest.body.id}`);
    expect(cross.status).toBe(404);
  });

  it('400 for malformed UUID in path', async () => {
    const token = await signTestJwt(USER_A);
    const res = await getJson<{ error: string }>(token, '/v1/source-records/not-a-uuid');
    expect(res.status).toBe(400);
  });
});

describe('PATCH /v1/source-records/:id/notes', () => {
  it('null vs empty string are distinct', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const ingest = await postJson<SourceRecordResponse>(token, '/v1/source-records/manual', {
      legalEntityId: le.id,
      sourceRecordType: 'bank_transaction',
      externalId: 'NOTE',
      rawPayload: {},
    });
    const id = ingest.body.id;

    const empty = await patchJson<SourceRecordResponse>(token, `/v1/source-records/${id}/notes`, {
      notes: '',
    });
    expect(empty.status).toBe(200);
    expect(empty.body.notes).toBe('');

    const nulled = await patchJson<SourceRecordResponse>(token, `/v1/source-records/${id}/notes`, {
      notes: null,
    });
    expect(nulled.body.notes).toBeNull();
  });

  it('404 for cross-tenant id', async () => {
    const tokenA = await signTestJwt(USER_A);
    const tokenB = await signTestJwt(USER_B);
    const leA = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    await seedLegalEntity(TENANT_B, OIB_RAW_B, 'Tenant B LE');
    const ingest = await postJson<SourceRecordResponse>(tokenA, '/v1/source-records/manual', {
      legalEntityId: leA.id,
      sourceRecordType: 'bank_transaction',
      externalId: 'XR',
      rawPayload: {},
    });
    const cross = await patchJson<{ error: string }>(
      tokenB,
      `/v1/source-records/${ingest.body.id}/notes`,
      { notes: 'hostile' },
    );
    expect(cross.status).toBe(404);
  });
});

describe('DELETE behavior', () => {
  it('DELETE on /v1/source-records/:id returns 404 (not registered)', async () => {
    const token = await signTestJwt(USER_A);
    const le = await seedLegalEntity(TENANT_A, OIB_RAW_A);
    const ingest = await postJson<SourceRecordResponse>(token, '/v1/source-records/manual', {
      legalEntityId: le.id,
      sourceRecordType: 'bank_transaction',
      externalId: 'NODEL',
      rawPayload: {},
    });
    const res = await app.inject({
      method: 'DELETE',
      url: `/v1/source-records/${ingest.body.id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
  });
});
