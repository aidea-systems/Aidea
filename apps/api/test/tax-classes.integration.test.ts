import { type Database, tenants, userTenantAccess } from '@bi/db';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

const TENANT_A = '00000000-0000-0000-0000-00000000ad01';
const TENANT_B = '00000000-0000-0000-0000-00000000ad02';
const USER_A = '00000000-0000-0000-0000-0000000ad0a1';
const USER_B = '00000000-0000-0000-0000-0000000ad0a2';

const OIB_RAW_A = '18683136487';
const OIB_RAW_B = '12345678903';
const MISSING_UUID = '00000000-0000-0000-0000-0000000000aa';

let app: FastifyInstance;
let serviceDb: Database;
let superuserDb: Database;
let tokenA: string;
let tokenB: string;
let legalEntityId: string;

async function cleanupTestData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    for (const table of ['tax_classes', 'party_tax_ids', 'parties', 'legal_entities']) {
      await tx.execute(
        sql.raw(`delete from app.${table} where tenant_id in ('${TENANT_A}', '${TENANT_B}')`),
      );
    }
  });
}

type Json = Record<string, unknown>;

async function call(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  token: string,
  url: string,
  payload?: Json,
): Promise<{ status: number; body: Json }> {
  const res = await app.inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${token}`,
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  return { status: res.statusCode, body: res.json() as Json };
}

async function created(token: string, url: string, payload: Json): Promise<Json> {
  const res = await call('POST', token, url, payload);
  if (res.status !== 201) {
    throw new Error(`fixture POST ${url} answered ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

/** A drinks class at 25% VAT and 3% consumption tax, unless overridden. */
function drinks(overrides: Json = {}): Json {
  return {
    legalEntityId,
    name: 'Piće',
    vatRateBp: 2500,
    consumptionTaxRateBp: 300,
    ...overrides,
  };
}

beforeAll(async () => {
  ({ app, serviceDb, superuserDb } = await buildTestApp());

  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'Tax Classes Test Tenant A' },
      { id: TENANT_B, name: 'Tax Classes Test Tenant B' },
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
  const le = await created(tokenA, '/v1/legal-entities', { name: 'Tax API Co', oib: OIB_RAW_A });
  legalEntityId = String(le.id);
});

describe('POST /v1/tax-classes', () => {
  it('creates a class and serves it back', async () => {
    const res = await call(
      'POST',
      tokenA,
      '/v1/tax-classes',
      drinks({ metadata: { town: 'Osijek' } }),
    );

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      tenantId: TENANT_A,
      legalEntityId,
      name: 'Piće',
      vatRateBp: 2500,
      consumptionTaxRateBp: 300,
      metadata: { town: 'Osijek' },
      isActive: true,
      deactivatedAt: null,
    });

    const fetched = await call('GET', tokenA, `/v1/tax-classes/${String(res.body.id)}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body).toEqual(res.body);
  });

  it('trims the name and treats a missing consumption tax rate as 0', async () => {
    const res = await call('POST', tokenA, '/v1/tax-classes', {
      legalEntityId,
      name: '  Hrana  ',
      vatRateBp: 1300,
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'Hrana', vatRateBp: 1300, consumptionTaxRateBp: 0 });
  });

  it('answers 400 invalid_body for a malformed request', async () => {
    const malformed: Json[] = [
      { legalEntityId, name: 'Piće' }, // the VAT rate is never assumed
      drinks({ name: '   ' }),
      drinks({ name: 'x'.repeat(121) }),
      drinks({ vatRateBp: '2500' }),
      drinks({ vatRateBp: 25.5 }), // a percent with decimals is not basis points
      drinks({ consumptionTaxRateBp: null }),
      drinks({ isActive: false }), // server-decided field
      drinks({ vatRate: 25 }), // unknown field
    ];
    for (const payload of malformed) {
      const res = await call('POST', tokenA, '/v1/tax-classes', payload);
      expect([JSON.stringify(payload), res.status, res.body.error]).toEqual([
        JSON.stringify(payload),
        400,
        'invalid_body',
      ]);
    }
  });

  it('answers 400 for a rate outside 0 to 10000 and says which one', async () => {
    const vat = await call('POST', tokenA, '/v1/tax-classes', drinks({ vatRateBp: 10_001 }));
    expect(vat.status).toBe(400);
    expect(vat.body).toEqual({
      error: 'invalid_vat_rate',
      details: { kind: 'InvalidBasisPoints', input: 10_001 },
    });

    const consumption = await call(
      'POST',
      tokenA,
      '/v1/tax-classes',
      drinks({ consumptionTaxRateBp: -1 }),
    );
    expect([consumption.status, consumption.body.error]).toEqual([
      400,
      'invalid_consumption_tax_rate',
    ]);

    const le = await call('POST', tokenA, '/v1/tax-classes', drinks({ legalEntityId: 'nope' }));
    expect([le.status, le.body.error]).toEqual([400, 'invalid_legal_entity_id']);
  });

  it('answers 404 for an unknown legal entity and 409 for a taken name', async () => {
    const unknown = await call(
      'POST',
      tokenA,
      '/v1/tax-classes',
      drinks({ legalEntityId: MISSING_UUID }),
    );
    expect([unknown.status, unknown.body.error]).toEqual([404, 'legal_entity_not_found']);

    await created(tokenA, '/v1/tax-classes', drinks());
    const taken = await call('POST', tokenA, '/v1/tax-classes', drinks({ name: 'PIĆE' }));
    expect(taken.status).toBe(409);
    expect(taken.body).toMatchObject({ error: 'TaxClassNameAlreadyExists', name: 'PIĆE' });
  });

  it('requires authentication', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/tax-classes', payload: drinks() });
    expect(res.statusCode).toBe(401);
  });
});

describe('PATCH /v1/tax-classes/:id', () => {
  it('changes a rate and keeps a record of the change', async () => {
    const taxClass = await created(tokenA, '/v1/tax-classes', drinks());
    const url = `/v1/tax-classes/${String(taxClass.id)}`;

    const res = await call('PATCH', tokenA, url, { consumptionTaxRateBp: 200 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Piće', vatRateBp: 2500, consumptionTaxRateBp: 200 });
    expect((res.body.metadata as Json).rate_history).toMatchObject([
      {
        vatRateBp: { from: 2500, to: 2500 },
        consumptionTaxRateBp: { from: 300, to: 200 },
        by: USER_A,
      },
    ]);

    const renamed = await call('PATCH', tokenA, url, { name: '  Pića  ' });
    expect(renamed.body).toMatchObject({ name: 'Pića', consumptionTaxRateBp: 200 });
  });

  it('treats an empty body as a no-op', async () => {
    const taxClass = await created(tokenA, '/v1/tax-classes', drinks());
    const res = await call('PATCH', tokenA, `/v1/tax-classes/${String(taxClass.id)}`, {});
    expect(res.status).toBe(200);
    expect(res.body).toEqual(taxClass);
  });

  it('answers 400 for a malformed request', async () => {
    const taxClass = await created(tokenA, '/v1/tax-classes', drinks());
    const url = `/v1/tax-classes/${String(taxClass.id)}`;

    const cases: Array<[Json, string]> = [
      [{ legalEntityId: MISSING_UUID }, 'invalid_body'], // create-only
      [{ name: '' }, 'invalid_body'],
      [{ vatRateBp: 12.5 }, 'invalid_body'],
      [{ vatRateBp: 20_000 }, 'invalid_vat_rate'],
      [{ consumptionTaxRateBp: -5 }, 'invalid_consumption_tax_rate'],
    ];
    for (const [payload, error] of cases) {
      const res = await call('PATCH', tokenA, url, payload);
      expect([JSON.stringify(payload), res.status, res.body.error]).toEqual([
        JSON.stringify(payload),
        400,
        error,
      ]);
    }

    const badId = await call('PATCH', tokenA, '/v1/tax-classes/nope', { name: 'x' });
    expect([badId.status, badId.body.error]).toEqual([400, 'invalid_tax_class_id']);
  });

  it('answers 404 for an unknown class and 409 for a taken name or an inactive class', async () => {
    const unknown = await call('PATCH', tokenA, `/v1/tax-classes/${MISSING_UUID}`, { name: 'x' });
    expect([unknown.status, unknown.body.error]).toEqual([404, 'tax_class_not_found']);

    const drinksClass = await created(tokenA, '/v1/tax-classes', drinks());
    const food = await created(
      tokenA,
      '/v1/tax-classes',
      drinks({ name: 'Hrana', vatRateBp: 1300 }),
    );

    const taken = await call('PATCH', tokenA, `/v1/tax-classes/${String(food.id)}`, {
      name: 'piće',
    });
    expect([taken.status, taken.body.error]).toEqual([409, 'TaxClassNameAlreadyExists']);

    const url = `/v1/tax-classes/${String(drinksClass.id)}`;
    expect((await call('POST', tokenA, `${url}/deactivate`, {})).status).toBe(200);
    const inactive = await call('PATCH', tokenA, url, { vatRateBp: 1300 });
    expect([inactive.status, inactive.body.error]).toEqual([409, 'CannotUpdateInactiveTaxClass']);
  });
});

describe('POST /v1/tax-classes/:id/deactivate and /reactivate', () => {
  it('moves the class out of and back into use, with the reasons on record', async () => {
    const taxClass = await created(tokenA, '/v1/tax-classes', drinks());
    const url = `/v1/tax-classes/${String(taxClass.id)}`;

    const off = await call('POST', tokenA, `${url}/deactivate`, { reason: 'abolished' });
    expect(off.status).toBe(200);
    expect(off.body.isActive).toBe(false);
    expect(typeof off.body.deactivatedAt).toBe('string');

    const again = await call('POST', tokenA, `${url}/deactivate`, {});
    expect(again.status).toBe(200);
    expect(again.body).toEqual(off.body);

    const on = await call('POST', tokenA, `${url}/reactivate`, { reason: 'back' });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ isActive: true, deactivatedAt: null });
    expect((on.body.metadata as Json).lifecycle_history).toMatchObject([
      { event: 'deactivate', reason: 'abolished' },
      { event: 'reactivate', reason: 'back' },
    ]);
  });

  it('answers 404 for an unknown class', async () => {
    for (const action of ['deactivate', 'reactivate']) {
      const res = await call('POST', tokenA, `/v1/tax-classes/${MISSING_UUID}/${action}`, {});
      expect([res.status, res.body.error]).toEqual([404, 'tax_class_not_found']);
    }
  });
});

describe('GET /v1/tax-classes', () => {
  it('lists by name, filters, hides inactive classes by default and pages', async () => {
    const drinksClass = await created(tokenA, '/v1/tax-classes', drinks());
    const food = await created(
      tokenA,
      '/v1/tax-classes',
      drinks({ name: 'Hrana', vatRateBp: 1300 }),
    );
    const old = await created(tokenA, '/v1/tax-classes', drinks({ name: 'Staro', vatRateBp: 500 }));
    await call('POST', tokenA, `/v1/tax-classes/${String(old.id)}/deactivate`, {});

    const names = async (query: string): Promise<unknown[]> => {
      const res = await call('GET', tokenA, `/v1/tax-classes${query}`);
      expect(res.status).toBe(200);
      return (res.body.taxClasses as Json[]).map((t) => t.name);
    };

    expect(await names('')).toEqual(['Hrana', 'Piće']);
    expect(await names('?includeInactive=true')).toEqual(['Hrana', 'Piće', 'Staro']);
    expect(await names(`?legalEntityId=${legalEntityId}`)).toEqual(['Hrana', 'Piće']);
    expect(await names(`?legalEntityId=${MISSING_UUID}`)).toEqual([]);

    const pageOne = await call('GET', tokenA, '/v1/tax-classes?limit=1');
    expect((pageOne.body.taxClasses as Json[]).map((t) => t.id)).toEqual([food.id]);
    const pageTwo = await call(
      'GET',
      tokenA,
      `/v1/tax-classes?limit=1&cursor=${String(pageOne.body.nextCursor)}`,
    );
    expect((pageTwo.body.taxClasses as Json[]).map((t) => t.id)).toEqual([drinksClass.id]);
    expect(pageTwo.body.nextCursor).toBeNull();
  });

  it('answers 400 for a malformed query', async () => {
    const cases: Array<[string, string]> = [
      ['?includeInactive=yes', 'invalid_query'],
      ['?limit=0', 'invalid_query'],
      ['?legalEntityId=nope', 'invalid_legal_entity_id'],
      ['?cursor=not-a-cursor', 'invalid_cursor'],
    ];
    for (const [query, error] of cases) {
      const res = await call('GET', tokenA, `/v1/tax-classes${query}`);
      expect([query, res.status, res.body.error]).toEqual([query, 400, error]);
    }
  });
});

describe('/v1/tax-classes: tenant isolation', () => {
  it('shows another tenant nothing and lets it change nothing', async () => {
    const taxClass = await created(tokenA, '/v1/tax-classes', drinks());
    const url = `/v1/tax-classes/${String(taxClass.id)}`;

    const read = await call('GET', tokenB, url);
    expect([read.status, read.body.error]).toEqual([404, 'tax_class_not_found']);

    const list = await call('GET', tokenB, '/v1/tax-classes?includeInactive=true');
    expect(list.body.taxClasses).toEqual([]);

    const patch = await call('PATCH', tokenB, url, { vatRateBp: 0 });
    expect([patch.status, patch.body.error]).toEqual([404, 'tax_class_not_found']);

    const deactivate = await call('POST', tokenB, `${url}/deactivate`, {});
    expect([deactivate.status, deactivate.body.error]).toEqual([404, 'tax_class_not_found']);

    // Tenant B creating a class under tenant A's legal entity.
    const create = await call('POST', tokenB, '/v1/tax-classes', drinks());
    expect([create.status, create.body.error]).toEqual([404, 'legal_entity_not_found']);

    // Tenant B may use the same name in its own books.
    const ownLe = await created(tokenB, '/v1/legal-entities', { name: 'B Co', oib: OIB_RAW_B });
    const own = await call('POST', tokenB, '/v1/tax-classes', drinks({ legalEntityId: ownLe.id }));
    expect(own.status).toBe(201);

    const untouched = await call('GET', tokenA, url);
    expect(untouched.body).toEqual(taxClass);
  });

  it('has no way to delete a class', async () => {
    const taxClass = await created(tokenA, '/v1/tax-classes', drinks());
    const res = await call('DELETE', tokenA, `/v1/tax-classes/${String(taxClass.id)}`);
    expect(res.status).toBe(404);
  });
});
