import { SYSTEM_ACTOR_ID } from '@bi/core';
import { type Database, tenants, userTenantAccess, withExplicitTenant } from '@bi/db';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureOwnerAtGroup } from './helpers/access.js';
import {
  TEST_FIXTURE_TABLE,
  createTestFixtureTable,
  dropTestFixtureTable,
  seedTestFixtureRow,
  selectAllTestFixture,
} from './helpers/rls-fixture.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

// Deterministic UUIDs so the suite is idempotent against the local DB.
const TENANT_A = '00000000-0000-0000-0000-00000000a001';
const TENANT_B = '00000000-0000-0000-0000-00000000a002';
const TENANT_OTHER = '00000000-0000-0000-0000-00000000a003';
const USER_A = '00000000-0000-0000-0000-0000000000a1';
const USER_B = '00000000-0000-0000-0000-0000000000a2';
const USER_C = '00000000-0000-0000-0000-0000000000a3';
const USER_D = '00000000-0000-0000-0000-0000000000a4';

let app: FastifyInstance;
let serviceDb: Database;
let userDb: Database;
let superuserDb: Database;

beforeAll(async () => {
  ({ app, serviceDb, userDb, superuserDb } = await buildTestApp());

  // Tenants: idempotent so re-running the suite without `supabase:reset`
  // does not double-insert.
  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'Test Tenant A' },
      { id: TENANT_B, name: 'Test Tenant B' },
    ])
    .onConflictDoNothing();

  // ADR 0010 / migration 0001 deliberately does not grant DELETE on
  // app.user_tenant_access to app_service — revoking access is a deactivation,
  // not a delete (ADR 0009). So the test re-syncs state via UPSERT and
  // represents "no access" by upserting an INACTIVE row (filtered out by the
  // middleware's `is_active = true` clause).
  const desiredAccess: {
    userId: string;
    tenantId: string;
    roles: string[];
    isActive: boolean;
  }[] = [
    { userId: USER_A, tenantId: TENANT_A, roles: ['owner'], isActive: true },
    { userId: USER_B, tenantId: TENANT_B, roles: ['owner'], isActive: true },
    { userId: USER_C, tenantId: TENANT_A, roles: ['member'], isActive: true },
    { userId: USER_C, tenantId: TENANT_B, roles: ['member'], isActive: true },
    // USER_D: inactive row so the middleware sees zero active access rows.
    { userId: USER_D, tenantId: TENANT_A, roles: [], isActive: false },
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

  await createTestFixtureTable(superuserDb);
  await seedTestFixtureRow(serviceDb, TENANT_A, 'tenant-a-row');
  await seedTestFixtureRow(serviceDb, TENANT_B, 'tenant-b-row');

  await app.ready();
});

afterAll(async () => {
  await dropTestFixtureTable(superuserDb);
  await app.close();
});

describe('GET /health', () => {
  it('is reachable without an Authorization header', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });
});

describe('GET /whoami — auth boundary', () => {
  it('returns 401 with no Authorization header', async () => {
    const res = await app.inject({ method: 'GET', url: '/whoami' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'unauthorized' });
  });

  it('returns 401 for a malformed JWT', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/whoami',
      headers: { authorization: 'Bearer not-a-real-jwt' },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('GET /whoami — tenant resolution', () => {
  it('auto-selects the only tenant for a single-tenant user', async () => {
    const token = await signTestJwt(USER_A);
    const res = await app.inject({
      method: 'GET',
      url: '/whoami',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { tenantId: string; userId: string; roles: string[] };
    expect(body.tenantId).toBe(TENANT_A);
    expect(body.userId).toBe(USER_A);
    expect(body.roles).toEqual(['owner']);
  });

  it('returns 400 with available_tenant_ids when a multi-tenant user omits x-tenant-id', async () => {
    const token = await signTestJwt(USER_C);
    const res = await app.inject({
      method: 'GET',
      url: '/whoami',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: string; available_tenant_ids: string[] };
    expect(body.error).toBe('tenant_required');
    expect(body.available_tenant_ids.sort()).toEqual([TENANT_A, TENANT_B].sort());
  });

  it('selects the requested tenant when a multi-tenant user supplies a valid x-tenant-id', async () => {
    const token = await signTestJwt(USER_C);
    const res = await app.inject({
      method: 'GET',
      url: '/whoami',
      headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT_B },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { tenantId: string };
    expect(body.tenantId).toBe(TENANT_B);
  });

  it('returns 403 when x-tenant-id references a tenant the user does not have access to', async () => {
    const token = await signTestJwt(USER_C);
    const res = await app.inject({
      method: 'GET',
      url: '/whoami',
      headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT_OTHER },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden' });
  });

  it('returns 403 for a user with no access rows', async () => {
    const token = await signTestJwt(USER_D);
    const res = await app.inject({
      method: 'GET',
      url: '/whoami',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('cross-tenant RLS enforcement (load-bearing security test)', () => {
  it("user-mode queries see only the active tenant's rows; service-mode sees all", async () => {
    const seenAsTenantA = await withExplicitTenant(userDb, TENANT_A, USER_A, async (tx) => {
      const rows = await tx.execute(
        sql.raw(`select tenant_id, name from ${TEST_FIXTURE_TABLE} order by name`),
      );
      return rows as unknown as readonly { tenant_id: string; name: string }[];
    });
    expect(seenAsTenantA).toHaveLength(1);
    expect(seenAsTenantA[0]?.tenant_id).toBe(TENANT_A);
    expect(seenAsTenantA[0]?.name).toBe('tenant-a-row');

    const seenAsTenantB = await withExplicitTenant(userDb, TENANT_B, USER_B, async (tx) => {
      const rows = await tx.execute(
        sql.raw(`select tenant_id, name from ${TEST_FIXTURE_TABLE} order by name`),
      );
      return rows as unknown as readonly { tenant_id: string; name: string }[];
    });
    expect(seenAsTenantB).toHaveLength(1);
    expect(seenAsTenantB[0]?.tenant_id).toBe(TENANT_B);
    expect(seenAsTenantB[0]?.name).toBe('tenant-b-row');

    // Service-mode bypasses RLS entirely.
    const seenAsService = await selectAllTestFixture(serviceDb);
    expect(seenAsService).toHaveLength(2);
  });
});

describe('withExplicitTenant + SYSTEM_ACTOR_ID', () => {
  it('sets app.current_user_id to SYSTEM_ACTOR_ID inside the transaction', async () => {
    const observed = await withExplicitTenant(serviceDb, TENANT_A, SYSTEM_ACTOR_ID, async (tx) => {
      const rows = await tx.execute(
        sql`select current_setting('app.current_user_id', true) as actor, current_setting('app.current_tenant_id', true) as tenant`,
      );
      return rows as unknown as readonly { actor: string; tenant: string }[];
    });
    expect(observed[0]?.actor).toBe(SYSTEM_ACTOR_ID);
    expect(observed[0]?.tenant).toBe(TENANT_A);
  });
});
