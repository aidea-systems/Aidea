import { type Database, tenants, userTenantAccess } from '@bi/db';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

/**
 * /v1/business-units over HTTP, through the same app factory production
 * uses. The org package's own suite covers the rules in depth; this file
 * covers what only the HTTP layer adds: status codes, request validation,
 * name trimming, and tenant isolation as seen by a client.
 */

const TENANT_A = '00000000-0000-0000-0000-00000000ab01';
const TENANT_B = '00000000-0000-0000-0000-00000000ab02';
const USER_A = '00000000-0000-0000-0000-0000000ab0a1';
const USER_B = '00000000-0000-0000-0000-0000000ab0a2';

const OIB_1 = '18683136487';
const OIB_2 = '12345678903';
const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';

type UnitBody = {
  id: string;
  tenantId: string;
  legalEntityId: string;
  name: string;
  metadata: Record<string, unknown>;
  isActive: boolean;
  deactivatedAt: string | null;
  error?: string;
};

let app: FastifyInstance;
let serviceDb: Database;
let superuserDb: Database;
let tokenA: string;
let tokenB: string;

async function cleanupTestData(db: Database): Promise<void> {
  const tenantList = `('${TENANT_A}', '${TENANT_B}')`;
  await db.transaction(async (tx) => {
    // Children before parents: switches, then units, then legal entities.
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
  ({ app, serviceDb, superuserDb } = await buildTestApp());

  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'BusinessUnits Test Tenant A' },
      { id: TENANT_B, name: 'BusinessUnits Test Tenant B' },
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
  }

  await cleanupTestData(superuserDb);
  await app.ready();
  tokenA = await signTestJwt(USER_A);
  tokenB = await signTestJwt(USER_B);
});

afterAll(async () => {
  await cleanupTestData(superuserDb);
  await app.close();
});

beforeEach(async () => {
  await cleanupTestData(superuserDb);
});

async function send<T>(
  method: 'GET' | 'POST' | 'PATCH',
  token: string | null,
  url: string,
  payload?: Record<string, unknown>,
): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = {};
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const res = await app.inject(
    payload === undefined
      ? { method, url, headers }
      : { method, url, headers: { ...headers, 'content-type': 'application/json' }, payload },
  );
  return { status: res.statusCode, body: res.json() as T };
}

async function legalEntity(token: string, name: string, oib: string): Promise<string> {
  const res = await send<{ id: string }>('POST', token, '/v1/legal-entities', { name, oib });
  if (res.status !== 201) throw new Error(`fixture legal entity: ${JSON.stringify(res.body)}`);
  return res.body.id;
}

async function unit(token: string, legalEntityId: string, name: string): Promise<UnitBody> {
  const res = await send<UnitBody>('POST', token, '/v1/business-units', { legalEntityId, name });
  if (res.status !== 201) throw new Error(`fixture business unit: ${JSON.stringify(res.body)}`);
  return res.body;
}

describe('auth boundary', () => {
  it('rejects a request without a token', async () => {
    const res = await send('GET', null, '/v1/business-units');
    expect(res.status).toBe(401);
  });
});

describe('POST /v1/business-units', () => {
  it('creates a unit and returns it, with the name trimmed', async () => {
    const le = await legalEntity(tokenA, 'Ugostiteljstvo d.o.o.', OIB_1);

    const res = await send<UnitBody>('POST', tokenA, '/v1/business-units', {
      legalEntityId: le,
      name: '  Caffe bar Centar  ',
      metadata: { seats: 40 },
    });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      tenantId: TENANT_A,
      legalEntityId: le,
      name: 'Caffe bar Centar',
      metadata: { seats: 40 },
      isActive: true,
      deactivatedAt: null,
    });

    const fetched = await send<UnitBody>('GET', tokenA, `/v1/business-units/${res.body.id}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body.name).toBe('Caffe bar Centar');
  });

  it.each([
    ['a blank name', { name: '   ' }],
    ['a name over the limit', { name: 'x'.repeat(121) }],
    ['an unknown field', { name: 'Caffe', venueType: 'cafe' }],
    ['a missing name', {}],
  ])('answers 400 invalid_body for %s', async (_label, overrides) => {
    const le = await legalEntity(tokenA, 'A d.o.o.', OIB_1);
    const res = await send<{ error: string }>('POST', tokenA, '/v1/business-units', {
      legalEntityId: le,
      ...overrides,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_body');
  });

  it('answers 400 for a legal entity id that is not a UUID', async () => {
    const res = await send<{ error: string }>('POST', tokenA, '/v1/business-units', {
      legalEntityId: 'not-a-uuid',
      name: 'Caffe',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_legal_entity_id');
  });

  it('answers 404 for an unknown legal entity and for one in another tenant', async () => {
    const foreign = await legalEntity(tokenB, 'Tuđa firma d.o.o.', OIB_1);

    for (const legalEntityId of [UNKNOWN_ID, foreign]) {
      const res = await send<{ error: string }>('POST', tokenA, '/v1/business-units', {
        legalEntityId,
        name: 'Uljez',
      });
      expect(res.status).toBe(404);
      expect(res.body.error).toBe('legal_entity_not_found');
    }
  });

  it('answers 409 when the name is taken in the tenant, whatever the case', async () => {
    const le = await legalEntity(tokenA, 'A d.o.o.', OIB_1);
    await unit(tokenA, le, 'Restoran Stari grad');

    const res = await send<{ error: string }>('POST', tokenA, '/v1/business-units', {
      legalEntityId: le,
      name: 'RESTORAN STARI GRAD',
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('BusinessUnitNameAlreadyExists');
  });
});

describe('GET /v1/business-units', () => {
  it('lists by name, filters by legal entity and inactive, and pages with the cursor', async () => {
    const le1 = await legalEntity(tokenA, 'Prva d.o.o.', OIB_1);
    const le2 = await legalEntity(tokenA, 'Druga d.o.o.', OIB_2);
    await unit(tokenA, le1, 'Restoran Stari grad');
    await unit(tokenA, le1, 'Caffe bar Centar');
    const closed = await unit(tokenA, le2, 'Ljetna terasa');
    await send('POST', tokenA, `/v1/business-units/${closed.id}/deactivate`, {});

    type Page = { businessUnits: UnitBody[]; nextCursor: string | null };
    const names = (page: Page) => page.businessUnits.map((u) => u.name);

    const all = await send<Page>('GET', tokenA, '/v1/business-units');
    expect(all.status).toBe(200);
    expect(names(all.body)).toEqual(['Caffe bar Centar', 'Restoran Stari grad']);
    expect(all.body.nextCursor).toBeNull();

    const withInactive = await send<Page>('GET', tokenA, '/v1/business-units?includeInactive=true');
    expect(names(withInactive.body)).toEqual([
      'Caffe bar Centar',
      'Ljetna terasa',
      'Restoran Stari grad',
    ]);

    const ofSecond = await send<Page>(
      'GET',
      tokenA,
      `/v1/business-units?legalEntityId=${le2}&includeInactive=true`,
    );
    expect(names(ofSecond.body)).toEqual(['Ljetna terasa']);

    const first = await send<Page>('GET', tokenA, '/v1/business-units?limit=1');
    expect(names(first.body)).toEqual(['Caffe bar Centar']);
    expect(first.body.nextCursor).not.toBeNull();
    const second = await send<Page>(
      'GET',
      tokenA,
      `/v1/business-units?limit=1&cursor=${first.body.nextCursor}`,
    );
    expect(names(second.body)).toEqual(['Restoran Stari grad']);
    expect(second.body.nextCursor).toBeNull();
  });

  it('answers 400 for a malformed cursor, limit or legal entity id', async () => {
    for (const [query, error] of [
      ['cursor=not-a-cursor', 'invalid_cursor'],
      ['limit=0', 'invalid_query'],
      ['legalEntityId=nope', 'invalid_legal_entity_id'],
    ]) {
      const res = await send<{ error: string }>('GET', tokenA, `/v1/business-units?${query}`);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(error);
    }
  });
});

describe('PATCH /v1/business-units/:id', () => {
  it('renames a unit, trimming the new name', async () => {
    const le = await legalEntity(tokenA, 'A d.o.o.', OIB_1);
    const created = await unit(tokenA, le, 'Caffe bar Centar');

    const res = await send<UnitBody>('PATCH', tokenA, `/v1/business-units/${created.id}`, {
      name: ' Caffe bar Korzo ',
    });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Caffe bar Korzo');
    expect(res.body.legalEntityId).toBe(le);
  });

  it('refuses to change the legal entity', async () => {
    const le1 = await legalEntity(tokenA, 'Prva d.o.o.', OIB_1);
    const le2 = await legalEntity(tokenA, 'Druga d.o.o.', OIB_2);
    const created = await unit(tokenA, le1, 'Caffe bar Centar');

    const res = await send<{ error: string }>('PATCH', tokenA, `/v1/business-units/${created.id}`, {
      legalEntityId: le2,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_body');
  });

  it('answers 409 for a taken name and for an inactive unit, 404 for an unknown id', async () => {
    const le = await legalEntity(tokenA, 'A d.o.o.', OIB_1);
    await unit(tokenA, le, 'Restoran Stari grad');
    const other = await unit(tokenA, le, 'Caffe bar Centar');

    const taken = await send<{ error: string }>('PATCH', tokenA, `/v1/business-units/${other.id}`, {
      name: 'restoran stari grad',
    });
    expect(taken.status).toBe(409);
    expect(taken.body.error).toBe('BusinessUnitNameAlreadyExists');

    await send('POST', tokenA, `/v1/business-units/${other.id}/deactivate`, {});
    const inactive = await send<{ error: string }>(
      'PATCH',
      tokenA,
      `/v1/business-units/${other.id}`,
      { name: 'Novo ime' },
    );
    expect(inactive.status).toBe(409);
    expect(inactive.body.error).toBe('CannotUpdateInactiveBusinessUnit');

    const missing = await send<{ error: string }>(
      'PATCH',
      tokenA,
      `/v1/business-units/${UNKNOWN_ID}`,
      { name: 'X' },
    );
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('business_unit_not_found');
  });
});

describe('POST /v1/business-units/:id/deactivate and /reactivate', () => {
  it('toggles the unit and records the reason', async () => {
    const le = await legalEntity(tokenA, 'A d.o.o.', OIB_1);
    const created = await unit(tokenA, le, 'Ljetna terasa');

    const closed = await send<UnitBody>(
      'POST',
      tokenA,
      `/v1/business-units/${created.id}/deactivate`,
      { reason: 'end of season' },
    );
    expect(closed.status).toBe(200);
    expect(closed.body.isActive).toBe(false);
    expect(closed.body.deactivatedAt).not.toBeNull();
    expect(closed.body.metadata.lifecycle_history).toMatchObject([
      { event: 'deactivate', reason: 'end of season' },
    ]);

    const reopened = await send<UnitBody>(
      'POST',
      tokenA,
      `/v1/business-units/${created.id}/reactivate`,
    );
    expect(reopened.status).toBe(200);
    expect(reopened.body.isActive).toBe(true);
    expect(reopened.body.deactivatedAt).toBeNull();
  });
});

describe('tenant isolation over HTTP', () => {
  it('answers 404 to another tenant for read and every write, and lists nothing', async () => {
    const le = await legalEntity(tokenA, 'A d.o.o.', OIB_1);
    const mine = await unit(tokenA, le, 'Noćni klub Aurora');
    const url = `/v1/business-units/${mine.id}`;

    expect((await send('GET', tokenB, url)).status).toBe(404);
    expect((await send('PATCH', tokenB, url, { name: 'Oteto' })).status).toBe(404);
    expect((await send('POST', tokenB, `${url}/deactivate`, {})).status).toBe(404);
    expect((await send('POST', tokenB, `${url}/reactivate`, {})).status).toBe(404);

    const list = await send<{ businessUnits: UnitBody[] }>(
      'GET',
      tokenB,
      '/v1/business-units?includeInactive=true',
    );
    expect(list.body.businessUnits).toEqual([]);

    const untouched = await send<UnitBody>('GET', tokenA, url);
    expect(untouched.body).toMatchObject({ name: 'Noćni klub Aurora', isActive: true });
  });
});

describe('modules and presets with the real registry', () => {
  // This suite runs on the real module list, unlike
  // module-switches.integration.test.ts. It pins what is true today: two
  // always-on modules, one switchable module (the catalog), and two
  // presets that contain it. Extend it when a module or a preset is added.
  it('reports the always-on modules as on and the catalog as off for a new unit', async () => {
    const le = await legalEntity(tokenA, 'A d.o.o.', OIB_1);
    const created = await unit(tokenA, le, 'Caffe bar Centar');

    const res = await send<{ modules: { key: string; alwaysOn: boolean; enabled: boolean }[] }>(
      'GET',
      tokenA,
      `/v1/business-units/${created.id}/modules`,
    );
    expect(res.status).toBe(200);
    expect(res.body.modules).toMatchObject([
      { key: 'financial', alwaysOn: true, enabled: true },
      { key: 'org', alwaysOn: true, enabled: true },
      { key: 'catalog', alwaysOn: false, enabled: false },
    ]);
  });

  it('offers the cafe-bar and restaurant presets', async () => {
    const res = await send<{ presets: unknown[] }>('GET', tokenA, '/v1/presets');
    expect(res.status).toBe(200);
    expect(res.body.presets).toMatchObject([
      { key: 'cafe-bar', modules: ['catalog'] },
      { key: 'restaurant', modules: ['catalog'] },
    ]);
  });
});
