import { type Database, tenants, userTenantAccess, withExplicitTenant } from '@bi/db';
import { legalEntities, parties } from '@bi/financial';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

const TENANT_A = '00000000-0000-0000-0000-00000000a001';
const TENANT_B = '00000000-0000-0000-0000-00000000a002';
const TENANT_OTHER = '00000000-0000-0000-0000-00000000a003';
const USER_A = '00000000-0000-0000-0000-0000000000a1';
const USER_B = '00000000-0000-0000-0000-0000000000a2';
const USER_C = '00000000-0000-0000-0000-0000000000a3';

const OIB_RAW_A = '18683136487';
const OIB_RAW_B = '12345678903';
const OIB_RAW_C = '98765432106';

let app: FastifyInstance;
let serviceDb: Database;
let userDb: Database;
let superuserDb: Database;

async function cleanupLegalEntityRows(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql.raw(
        `delete from app.parties where tenant_id in ('${TENANT_A}', '${TENANT_B}', '${TENANT_OTHER}')`,
      ),
    );
    await tx.execute(
      sql.raw(
        `delete from app.legal_entities where tenant_id in ('${TENANT_A}', '${TENANT_B}', '${TENANT_OTHER}')`,
      ),
    );
  });
}

beforeAll(async () => {
  ({ app, serviceDb, userDb, superuserDb } = await buildTestApp());

  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'Test Tenant A' },
      { id: TENANT_B, name: 'Test Tenant B' },
    ])
    .onConflictDoNothing();

  const desiredAccess = [
    { userId: USER_A, tenantId: TENANT_A, roles: ['owner'], isActive: true },
    { userId: USER_B, tenantId: TENANT_B, roles: ['owner'], isActive: true },
    { userId: USER_C, tenantId: TENANT_A, roles: ['member'], isActive: true },
    { userId: USER_C, tenantId: TENANT_B, roles: ['member'], isActive: true },
  ];
  for (const row of desiredAccess) {
    await serviceDb
      .insert(userTenantAccess)
      .values(row)
      .onConflictDoUpdate({
        target: [userTenantAccess.userId, userTenantAccess.tenantId],
        set: { roles: row.roles, isActive: row.isActive },
      });
    await ensureOwnerAtGroup(serviceDb, row);
  }

  await cleanupLegalEntityRows(superuserDb);
  await app.ready();
});

afterAll(async () => {
  await cleanupLegalEntityRows(superuserDb);
  await app.close();
});

beforeEach(async () => {
  await cleanupLegalEntityRows(superuserDb);
});

describe('POST /v1/legal-entities — auth boundary', () => {
  it('returns 401 with no Authorization header', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/legal-entities',
      payload: { name: 'X', oib: OIB_RAW_A },
    });
    expect(res.statusCode).toBe(401);
  });

  it('returns 403 when x-tenant-id references a tenant the user does not have access to', async () => {
    const token = await signTestJwt(USER_C);
    const res = await app.inject({
      method: 'POST',
      url: '/v1/legal-entities',
      headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT_OTHER },
      payload: { name: 'X', oib: OIB_RAW_A },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('POST /v1/legal-entities — happy path', () => {
  it('creates LegalEntity + self-Party and returns 201 with full LegalEntity body', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'POST',
      url: '/v1/legal-entities',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'HTTP Co', oib: OIB_RAW_A },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      id: string;
      tenantId: string;
      name: string;
      oib: string;
      basePartyId: string;
      defaultCurrency: string;
      isActive: boolean;
      vatId: { country: string; value: string } | null;
      fiscalYearStart: { month: number; day: number };
      createdAt: string;
    };
    expect(body.tenantId).toBe(TENANT_A);
    expect(body.name).toBe('HTTP Co');
    expect(body.oib).toBe(OIB_RAW_A);
    expect(body.defaultCurrency).toBe('EUR');
    expect(body.isActive).toBe(true);
    expect(body.vatId).toBeNull();
    expect(body.fiscalYearStart).toEqual({ month: 1, day: 1 });
    expect(typeof body.id).toBe('string');
    expect(typeof body.basePartyId).toBe('string');

    // Confirm both rows materialized in the DB.
    const leRows = await serviceDb
      .select()
      .from(legalEntities)
      .where(eq(legalEntities.id, body.id as never));
    expect(leRows).toHaveLength(1);

    const partyRows = await serviceDb
      .select()
      .from(parties)
      .where(eq(parties.id, body.basePartyId as never));
    expect(partyRows).toHaveLength(1);
    expect(partyRows[0]?.type).toBe('self');
    expect(partyRows[0]?.legalEntityId).toBe(body.id);
    expect(partyRows[0]?.relationships.is_self).toBe(true);
  });

  it('honors all optional fields', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'POST',
      url: '/v1/legal-entities',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        name: 'Full Co',
        oib: OIB_RAW_A,
        vatId: { country: 'HR', value: OIB_RAW_A },
        fiscalYearStart: { month: 4, day: 1 },
        defaultCurrency: 'CHF',
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      vatId: { country: string; value: string };
      fiscalYearStart: { month: number; day: number };
      defaultCurrency: string;
    };
    expect(body.vatId).toEqual({ country: 'HR', value: OIB_RAW_A });
    expect(body.fiscalYearStart).toEqual({ month: 4, day: 1 });
    expect(body.defaultCurrency).toBe('CHF');
  });
});

describe('POST /v1/legal-entities — validation errors (400)', () => {
  it('returns 400 invalid_body when required fields are missing', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'POST',
      url: '/v1/legal-entities',
      headers: { authorization: `Bearer ${token}` },
      payload: { oib: OIB_RAW_A }, // missing name
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: string; issues: unknown[] };
    expect(body.error).toBe('invalid_body');
    expect(Array.isArray(body.issues)).toBe(true);
  });

  it('returns 400 invalid_oib for a malformed OIB', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'POST',
      url: '/v1/legal-entities',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'X', oib: 'not-an-oib' },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: string; details: { kind: string } };
    expect(body.error).toBe('invalid_oib');
    expect(body.details.kind).toMatch(/^Oib/);
  });

  it('returns 400 invalid_currency for an unsupported currency code', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'POST',
      url: '/v1/legal-entities',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'X', oib: OIB_RAW_A, defaultCurrency: 'XYZ' },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: string; details: { kind: string } };
    expect(body.error).toBe('invalid_currency');
    expect(body.details.kind).toBe('InvalidCurrency');
  });
});

describe('POST /v1/legal-entities — conflict (409)', () => {
  it('returns 409 LegalEntityOibAlreadyExists on duplicate OIB within tenant', async () => {
    const token = await signTestJwt(USER_A);
    const first = await app.inject({
      method: 'POST',
      url: '/v1/legal-entities',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'First', oib: OIB_RAW_B },
    });
    expect(first.statusCode).toBe(201);

    const second = await app.inject({
      method: 'POST',
      url: '/v1/legal-entities',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'Second', oib: OIB_RAW_B },
    });
    expect(second.statusCode).toBe(409);
    const body = second.json() as { error: string; oib: string };
    expect(body.error).toBe('LegalEntityOibAlreadyExists');
    expect(body.oib).toBe(OIB_RAW_B);
  });
});

describe('POST /v1/legal-entities — cross-tenant isolation', () => {
  it('an entity created in tenant A is invisible to tenant B', async () => {
    const tokenA = await signTestJwt(USER_A);
    const created = await app.inject({
      method: 'POST',
      url: '/v1/legal-entities',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { name: 'A Only', oib: OIB_RAW_C },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json() as { id: string };

    // Direct DB read via tenant B context — should not find it.
    const fromB = await withExplicitTenant(userDb, TENANT_B, USER_B, (tx) =>
      tx
        .select()
        .from(legalEntities)
        .where(eq(legalEntities.id, body.id as never)),
    );
    expect(fromB).toHaveLength(0);
  });
});
