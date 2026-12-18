import { createModuleRegistry } from '@bi/core';
import { type Database, tenants, userTenantAccess } from '@bi/db';
import type { Preset } from '@bi/org';
import { sql } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createJwtVerifier } from '../src/http/auth/verify-jwt.js';
import { registerModuleGuard } from '../src/http/lib/module-guard.js';
import { authPlugin } from '../src/http/middleware/auth.js';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { TEST_JWT_SECRET, TEST_SUPABASE_URL, signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

/**
 * Module switches, presets and the module guard over HTTP.
 *
 * No switchable module exists in the real system yet, so the app under
 * test is built with a fixture registry standing in for the planned ones
 * (catalog, till needs catalog, table-service needs till). The guard is
 * exercised on a tiny second app with one guarded route, because no real
 * module has routes to guard yet. Everything else - auth, tenant
 * resolution, the database - is the real thing.
 */

const TENANT_A = '00000000-0000-0000-0000-00000000ac01';
const TENANT_B = '00000000-0000-0000-0000-00000000ac02';
const USER_A = '00000000-0000-0000-0000-0000000ac0a1';
const USER_B = '00000000-0000-0000-0000-0000000ac0a2';

const OIB_1 = '18683136487';
const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';

const registry = createModuleRegistry([
  { key: 'financial', alwaysOn: true, dependsOn: [] },
  { key: 'org', alwaysOn: true, dependsOn: ['financial'] },
  { key: 'catalog', alwaysOn: false, dependsOn: ['org'] },
  { key: 'till', alwaysOn: false, dependsOn: ['catalog', 'financial', 'org'] },
  { key: 'table-service', alwaysOn: false, dependsOn: ['till'] },
  // The app serves accommodation's routes, so its guard needs the
  // module to be registered. No test here switches it.
  { key: 'accommodation', alwaysOn: false, dependsOn: ['till', 'org', 'financial'] },
  // The same for the routes of tasks.
  { key: 'tasks', alwaysOn: false, dependsOn: ['org'] },
]);
// One per industry, as the real list must have. `hotel` switches nothing
// on, so it is the industry of a unit that should start with every
// module off.
const presets: readonly Preset[] = [
  { key: 'hotel', name: 'Hotel', modules: [] },
  { key: 'cafe', name: 'Cafe', modules: ['catalog', 'till'] },
  { key: 'restaurant', name: 'Restaurant', modules: ['catalog', 'till', 'table-service'] },
  { key: 'nightclub', name: 'Night club', modules: ['catalog', 'till'] },
];

type ModulesBody = { modules: { key: string; alwaysOn: boolean; enabled: boolean }[] };
type ErrorBody = { error: string; [key: string]: unknown };

let app: FastifyInstance;
let guardedApp: FastifyInstance;
let serviceDb: Database;
let userDb: Database;
let superuserDb: Database;
let tokenA: string;
let tokenB: string;

async function cleanupTestData(db: Database): Promise<void> {
  const tenantList = `('${TENANT_A}', '${TENANT_B}')`;
  await db.transaction(async (tx) => {
    for (const table of [
      'business_unit_modules',
      'business_units',
      'party_tax_ids',
      'parties',
      'legal_entities',
    ]) {
      await tx.execute(sql.raw(`delete from app.${table} where tenant_id in ${tenantList}`));
    }
  });
}

beforeAll(async () => {
  ({ app, serviceDb, userDb, superuserDb } = await buildTestApp({
    modules: { registry, presets },
  }));

  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'ModuleSwitches Test Tenant A' },
      { id: TENANT_B, name: 'ModuleSwitches Test Tenant B' },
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

  // A second app with the real auth plugin and one route behind the guard.
  guardedApp = Fastify({ logger: false });
  await guardedApp.register(async (scope) => {
    await scope.register(authPlugin, {
      serviceDb,
      jwtVerifier: createJwtVerifier({
        supabaseUrl: TEST_SUPABASE_URL,
        jwtSecret: TEST_JWT_SECRET,
      }),
    });
    const guard = registerModuleGuard(scope, { userDb, deps: { modules: registry } });
    scope.get(
      '/v1/business-units/:unitId/till/ping',
      { preHandler: guard('till') },
      async (request) => ({ unit: request.businessUnit?.name ?? null }),
    );
  });

  await cleanupTestData(superuserDb);
  await app.ready();
  await guardedApp.ready();
  tokenA = await signTestJwt(USER_A);
  tokenB = await signTestJwt(USER_B);
});

afterAll(async () => {
  await cleanupTestData(superuserDb);
  await app.close();
  await guardedApp.close();
});

beforeEach(async () => {
  await cleanupTestData(superuserDb);
});

async function send<T>(
  target: FastifyInstance,
  method: 'GET' | 'POST',
  token: string | null,
  url: string,
  payload?: Record<string, unknown>,
): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = {};
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const res = await target.inject(
    payload === undefined
      ? { method, url, headers }
      : { method, url, headers: { ...headers, 'content-type': 'application/json' }, payload },
  );
  return { status: res.statusCode, body: res.json() as T };
}

async function unit(token: string, name: string, industry = 'hotel'): Promise<string> {
  const le = await send<{ id: string }>(app, 'POST', token, '/v1/legal-entities', {
    name: `${name} d.o.o.`,
    oib: OIB_1,
  });
  if (le.status !== 201) throw new Error(`fixture legal entity: ${JSON.stringify(le.body)}`);
  const res = await send<{ id: string }>(app, 'POST', token, '/v1/business-units', {
    legalEntityId: le.body.id,
    name,
    industry,
  });
  if (res.status !== 201) throw new Error(`fixture business unit: ${JSON.stringify(res.body)}`);
  return res.body.id;
}

const on = (body: ModulesBody) => body.modules.filter((m) => m.enabled).map((m) => m.key);
const switchUrl = (id: string, moduleKey: string, action: 'enable' | 'disable') =>
  `/v1/business-units/${id}/modules/${moduleKey}/${action}`;

describe('GET /v1/presets', () => {
  it('lists the presets', async () => {
    const res = await send<{ presets: Preset[] }>(app, 'GET', tokenA, '/v1/presets');
    expect(res.status).toBe(200);
    expect(res.body.presets).toEqual(presets);
  });
});

describe('creating a business unit', () => {
  it('switches on the modules of the preset of its industry', async () => {
    const id = await unit(tokenA, 'Restoran Stari grad', 'restaurant');

    const res = await send<ModulesBody>(app, 'GET', tokenA, `/v1/business-units/${id}/modules`);
    expect(res.status).toBe(200);
    expect(on(res.body)).toEqual(['financial', 'org', 'catalog', 'till', 'table-service']);
  });

  it('switches nothing on for an industry whose preset is empty', async () => {
    const id = await unit(tokenA, 'Hotel Dunav', 'hotel');

    const res = await send<ModulesBody>(app, 'GET', tokenA, `/v1/business-units/${id}/modules`);
    expect(on(res.body)).toEqual(['financial', 'org']);
  });
});

describe('switching modules', () => {
  it('walks the dependency rules with the right status codes', async () => {
    const id = await unit(tokenA, 'Caffe bar Centar');

    const fresh = await send<ModulesBody>(app, 'GET', tokenA, `/v1/business-units/${id}/modules`);
    expect(on(fresh.body)).toEqual(['financial', 'org']);

    const tillFirst = await send<ErrorBody>(app, 'POST', tokenA, switchUrl(id, 'till', 'enable'));
    expect(tillFirst.status).toBe(409);
    expect(tillFirst.body).toMatchObject({ error: 'DependenciesNotEnabled', missing: ['catalog'] });

    const catalog = await send<ModulesBody>(
      app,
      'POST',
      tokenA,
      switchUrl(id, 'catalog', 'enable'),
      {
        reason: 'opening',
      },
    );
    expect(catalog.status).toBe(200);
    expect(on(catalog.body)).toEqual(['financial', 'org', 'catalog']);

    const till = await send<ModulesBody>(app, 'POST', tokenA, switchUrl(id, 'till', 'enable'));
    expect(till.status).toBe(200);
    expect(on(till.body)).toEqual(['financial', 'org', 'catalog', 'till']);

    const catalogOff = await send<ErrorBody>(
      app,
      'POST',
      tokenA,
      switchUrl(id, 'catalog', 'disable'),
    );
    expect(catalogOff.status).toBe(409);
    expect(catalogOff.body).toMatchObject({
      error: 'DependentModulesEnabled',
      dependents: ['till'],
    });

    const tillOff = await send<ModulesBody>(app, 'POST', tokenA, switchUrl(id, 'till', 'disable'));
    expect(tillOff.status).toBe(200);
    expect(on(tillOff.body)).toEqual(['financial', 'org', 'catalog']);
  });

  it('answers 404 for an unregistered module, 409 for an always-on one, 400 for a malformed key or body', async () => {
    const id = await unit(tokenA, 'Caffe bar Centar');

    const unknown = await send<ErrorBody>(
      app,
      'POST',
      tokenA,
      switchUrl(id, 'inventory', 'enable'),
    );
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe('module_not_found');

    for (const action of ['enable', 'disable'] as const) {
      const alwaysOn = await send<ErrorBody>(app, 'POST', tokenA, switchUrl(id, 'org', action));
      expect(alwaysOn.status).toBe(409);
      expect(alwaysOn.body.error).toBe('ModuleAlwaysOn');
    }

    const malformed = await send<ErrorBody>(app, 'POST', tokenA, switchUrl(id, 'Till', 'enable'));
    expect(malformed.status).toBe(400);
    expect(malformed.body.error).toBe('invalid_module_key');

    const badBody = await send<ErrorBody>(app, 'POST', tokenA, switchUrl(id, 'catalog', 'enable'), {
      enabled: true,
    });
    expect(badBody.status).toBe(400);
    expect(badBody.body.error).toBe('invalid_body');
  });

  it('answers 409 when switching on for an inactive unit', async () => {
    const id = await unit(tokenA, 'Ljetna terasa');
    await send(app, 'POST', tokenA, `/v1/business-units/${id}/deactivate`, {});

    const res = await send<ErrorBody>(app, 'POST', tokenA, switchUrl(id, 'catalog', 'enable'));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('BusinessUnitInactive');
  });

  it('answers 404 to another tenant and for an unknown unit', async () => {
    const id = await unit(tokenA, 'Caffe bar Centar', 'cafe');

    for (const [token, unitId] of [
      [tokenB, id],
      [tokenA, UNKNOWN_ID],
    ] as const) {
      expect((await send(app, 'GET', token, `/v1/business-units/${unitId}/modules`)).status).toBe(
        404,
      );
      expect((await send(app, 'POST', token, switchUrl(unitId, 'till', 'disable'))).status).toBe(
        404,
      );
      expect(
        (await send(app, 'POST', token, switchUrl(unitId, 'table-service', 'enable'))).status,
      ).toBe(404);
    }

    const mine = await send<ModulesBody>(app, 'GET', tokenA, `/v1/business-units/${id}/modules`);
    expect(on(mine.body)).toEqual(['financial', 'org', 'catalog', 'till']);
  });
});

describe('the module guard', () => {
  const ping = (id: string) => `/v1/business-units/${id}/till/ping`;

  it('lets a request through when the module is on, and passes the business unit along', async () => {
    const id = await unit(tokenA, 'Caffe bar Centar', 'cafe');

    const res = await send<{ unit: string }>(guardedApp, 'GET', tokenA, ping(id));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ unit: 'Caffe bar Centar' });
  });

  it('answers 403 while the module is off and 200 once it is switched on', async () => {
    const id = await unit(tokenA, 'Caffe bar Centar');

    const off = await send<ErrorBody>(guardedApp, 'GET', tokenA, ping(id));
    expect(off.status).toBe(403);
    expect(off.body).toMatchObject({ error: 'module_not_enabled', moduleKey: 'till' });

    await send(app, 'POST', tokenA, switchUrl(id, 'catalog', 'enable'));
    await send(app, 'POST', tokenA, switchUrl(id, 'till', 'enable'));
    expect((await send(guardedApp, 'GET', tokenA, ping(id))).status).toBe(200);

    await send(app, 'POST', tokenA, switchUrl(id, 'till', 'disable'));
    expect((await send(guardedApp, 'GET', tokenA, ping(id))).status).toBe(403);
  });

  it('answers 404 for another tenant and an unknown unit, 400 for a malformed id, 401 without a token', async () => {
    const id = await unit(tokenA, 'Caffe bar Centar', 'cafe');

    const foreign = await send<ErrorBody>(guardedApp, 'GET', tokenB, ping(id));
    expect(foreign.status).toBe(404);
    expect(foreign.body.error).toBe('business_unit_not_found');
    expect((await send(guardedApp, 'GET', tokenA, ping(UNKNOWN_ID))).status).toBe(404);

    const malformed = await send<ErrorBody>(guardedApp, 'GET', tokenA, ping('not-a-uuid'));
    expect(malformed.status).toBe(400);
    expect(malformed.body.error).toBe('invalid_business_unit_id');

    expect((await send(guardedApp, 'GET', null, ping(id))).status).toBe(401);
  });

  it('refuses to be created for a module that is not registered', async () => {
    const scratch = Fastify({ logger: false });
    const guard = registerModuleGuard(scratch, { userDb, deps: { modules: registry } });
    expect(() => guard('inventory')).toThrow(/not a registered module/);
    await scratch.close();
  });
});
