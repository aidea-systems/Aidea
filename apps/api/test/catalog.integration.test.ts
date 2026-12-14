import { type Database, tenants, userTenantAccess } from '@bi/db';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

/**
 * The catalog through HTTP, on the real module registry and the real
 * presets: the first routes that sit behind the module guard.
 */

const TENANT_A = '00000000-0000-0000-0000-00000000ba01';
const TENANT_B = '00000000-0000-0000-0000-00000000ba02';
const USER_A = '00000000-0000-0000-0000-0000000ba0a1';
const USER_B = '00000000-0000-0000-0000-0000000ba0a2';

const OIB_RAW_A = '18683136487';
const OIB_RAW_B = '12345678903';
const MISSING_UUID = '00000000-0000-0000-0000-0000000000aa';

let app: FastifyInstance;
let serviceDb: Database;
let superuserDb: Database;
let tokenA: string;
let tokenB: string;

/** A company, a drinks tax class, a cafe (catalog on by its preset) and a hotel (catalog switched off). */
let legalEntityId: string;
let drinksTax: string;
let cafe: string;
let hotel: string;

type Json = Record<string, unknown>;

async function cleanupTestData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    for (const table of [
      'articles',
      'article_groups',
      'business_unit_modules',
      'business_units',
      'tax_classes',
      'party_tax_ids',
      'parties',
      'legal_entities',
    ]) {
      await tx.execute(
        sql.raw(`delete from app.${table} where tenant_id in ('${TENANT_A}', '${TENANT_B}')`),
      );
    }
  });
}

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

const catalog = (unitId: string, rest: string) => `/v1/business-units/${unitId}/catalog/${rest}`;

async function group(name: string, unitId: string = cafe): Promise<string> {
  return String((await created(tokenA, catalog(unitId, 'article-groups'), { name })).id);
}

function articleBody(articleGroupId: string, overrides: Json = {}): Json {
  return {
    articleGroupId,
    name: 'Espresso',
    price: { amount: 180, currency: 'EUR' },
    taxClassId: drinksTax,
    ...overrides,
  };
}

async function expectAnswers(
  method: 'POST' | 'PATCH',
  url: string,
  cases: Array<[Json, number, string]>,
): Promise<void> {
  for (const [payload, status, error] of cases) {
    const res = await call(method, tokenA, url, payload);
    expect([JSON.stringify(payload), res.status, res.body.error]).toEqual([
      JSON.stringify(payload),
      status,
      error,
    ]);
  }
}

beforeAll(async () => {
  ({ app, serviceDb, superuserDb } = await buildTestApp());

  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'Catalog API Test Tenant A' },
      { id: TENANT_B, name: 'Catalog API Test Tenant B' },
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
  const le = await created(tokenA, '/v1/legal-entities', {
    name: 'Catalog API Co',
    oib: OIB_RAW_A,
  });
  legalEntityId = String(le.id);
  drinksTax = String(
    (
      await created(tokenA, '/v1/tax-classes', {
        legalEntityId,
        name: 'Piće',
        vatRateBp: 2500,
        consumptionTaxRateBp: 300,
      })
    ).id,
  );
  cafe = String(
    (
      await created(tokenA, '/v1/business-units', {
        legalEntityId,
        name: 'Caffe bar Centar',
        industry: 'cafe',
      })
    ).id,
  );
  // Every preset has the catalog in it by now, so this unit has it
  // switched off by hand: what depends on it first, then the catalog.
  hotel = String(
    (
      await created(tokenA, '/v1/business-units', {
        legalEntityId,
        name: 'Hotel Dunav',
        industry: 'hotel',
      })
    ).id,
  );
  for (const moduleKey of ['accommodation', 'till', 'catalog']) {
    const off = await call(
      'POST',
      tokenA,
      `/v1/business-units/${hotel}/modules/${moduleKey}/disable`,
      {},
    );
    if (off.status !== 200) throw new Error(`fixture: ${moduleKey} was not switched off`);
  }
});

describe('the catalog behind its switch', () => {
  it('is on for a cafe, whose preset contains it, and off for a venue that has it switched off', async () => {
    const on = await call('GET', tokenA, catalog(cafe, 'article-groups'));
    expect(on.status).toBe(200);
    expect(on.body).toEqual({ articleGroups: [], nextCursor: null });

    for (const [method, rest, payload] of [
      ['GET', 'article-groups', undefined],
      ['GET', 'articles', undefined],
      ['POST', 'article-groups', { name: 'Kava' }],
    ] as const) {
      const off = await call(method, tokenA, catalog(hotel, rest), payload);
      expect([off.status, off.body.error, off.body.moduleKey]).toEqual([
        403,
        'module_not_enabled',
        'catalog',
      ]);
    }
  });

  it('follows the switch both ways and keeps the data while off', async () => {
    const coffee = await group('Kava');
    const switchModule = (module: string, action: 'enable' | 'disable') =>
      call('POST', tokenA, `/v1/business-units/${cafe}/modules/${module}/${action}`, {});

    // A cafe's preset also switches on the till, which sells what the
    // catalog lists, and table service, which has the till issue its
    // receipts. Neither can go off underneath the one that needs it.
    const underTheTill = await switchModule('catalog', 'disable');
    expect(underTheTill.status).toBe(409);
    expect((await switchModule('till', 'disable')).status).toBe(409);
    expect((await switchModule('table-service', 'disable')).status).toBe(200);
    expect((await switchModule('till', 'disable')).status).toBe(200);

    const disable = await switchModule('catalog', 'disable');
    expect(disable.status).toBe(200);
    expect((await call('GET', tokenA, catalog(cafe, 'article-groups'))).status).toBe(403);

    const enable = await switchModule('catalog', 'enable');
    expect(enable.status).toBe(200);
    const back = await call('GET', tokenA, catalog(cafe, 'article-groups'));
    expect((back.body.articleGroups as Json[]).map((g) => g.id)).toEqual([coffee]);
  });

  it('answers 404 for an unknown venue and 400 for a malformed venue id', async () => {
    const unknown = await call('GET', tokenA, catalog(MISSING_UUID, 'articles'));
    expect([unknown.status, unknown.body.error]).toEqual([404, 'business_unit_not_found']);

    const malformed = await call('GET', tokenA, catalog('nope', 'articles'));
    expect([malformed.status, malformed.body.error]).toEqual([400, 'invalid_business_unit_id']);
  });
});

describe('article groups over HTTP', () => {
  it('creates, lists, edits, deactivates and reactivates a group', async () => {
    const res = await call('POST', tokenA, catalog(cafe, 'article-groups'), {
      name: '  Kava ',
      sortOrder: 2,
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      tenantId: TENANT_A,
      businessUnitId: cafe,
      name: 'Kava',
      sortOrder: 2,
      isActive: true,
    });
    const url = catalog(cafe, `article-groups/${String(res.body.id)}`);
    expect((await call('GET', tokenA, url)).body).toEqual(res.body);

    const edited = await call('PATCH', tokenA, url, { name: 'Topli napici', sortOrder: 1 });
    expect(edited.body).toMatchObject({ name: 'Topli napici', sortOrder: 1 });

    const off = await call('POST', tokenA, `${url}/deactivate`, { reason: 'seasonal' });
    expect([off.status, off.body.isActive]).toEqual([200, false]);
    expect((await call('GET', tokenA, catalog(cafe, 'article-groups'))).body.articleGroups).toEqual(
      [],
    );
    const withInactive = await call(
      'GET',
      tokenA,
      catalog(cafe, 'article-groups?includeInactive=true'),
    );
    expect(withInactive.body.articleGroups).toHaveLength(1);

    const on = await call('POST', tokenA, `${url}/reactivate`, {});
    expect(on.body).toMatchObject({ isActive: true, deactivatedAt: null });
  });

  it('refuses malformed, duplicate and unknown input with distinct answers', async () => {
    const coffee = await group('Kava');
    await expectAnswers('POST', catalog(cafe, 'article-groups'), [
      [{}, 400, 'invalid_body'],
      [{ name: '   ' }, 400, 'invalid_body'],
      [{ name: 'Pivo', sortOrder: -1 }, 400, 'invalid_body'],
      [{ name: 'Pivo', businessUnitId: hotel }, 400, 'invalid_body'], // the unit is the path's
      [{ name: 'KAVA' }, 409, 'ArticleGroupNameAlreadyExists'],
    ]);
    await expectAnswers('PATCH', catalog(cafe, `article-groups/${MISSING_UUID}`), [
      [{ name: 'x' }, 404, 'article_group_not_found'],
    ]);
    await expectAnswers('PATCH', catalog(cafe, 'article-groups/nope'), [
      [{ name: 'x' }, 400, 'invalid_article_group_id'],
    ]);

    await call('POST', tokenA, catalog(cafe, `article-groups/${coffee}/deactivate`), {});
    await expectAnswers('PATCH', catalog(cafe, `article-groups/${coffee}`), [
      [{ name: 'x' }, 409, 'CannotUpdateInactiveArticleGroup'],
    ]);
  });
});

describe('articles over HTTP', () => {
  it('creates an article with a price and serves it back', async () => {
    const coffee = await group('Kava');
    const res = await call(
      'POST',
      tokenA,
      catalog(cafe, 'articles'),
      articleBody(coffee, { name: ' Espresso ', sortOrder: 1 }),
    );
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      tenantId: TENANT_A,
      businessUnitId: cafe,
      legalEntityId,
      articleGroupId: coffee,
      name: 'Espresso',
      price: { amount: 180, currency: 'EUR' },
      taxClassId: drinksTax,
      sortOrder: 1,
      isActive: true,
    });

    const fetched = await call('GET', tokenA, catalog(cafe, `articles/${String(res.body.id)}`));
    expect(fetched.body).toEqual(res.body);
  });

  it('changes the price, and lists by group', async () => {
    const coffee = await group('Kava');
    const beer = await group('Pivo');
    const espresso = await created(tokenA, catalog(cafe, 'articles'), articleBody(coffee));
    const lager = await created(
      tokenA,
      catalog(cafe, 'articles'),
      articleBody(beer, { name: 'Točeno 0,5', price: { amount: 350, currency: 'EUR' } }),
    );

    const patched = await call('PATCH', tokenA, catalog(cafe, `articles/${String(espresso.id)}`), {
      price: { amount: 200, currency: 'EUR' },
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      name: 'Espresso',
      price: { amount: 200, currency: 'EUR' },
    });

    const ids = async (query: string): Promise<unknown[]> => {
      const res = await call('GET', tokenA, catalog(cafe, `articles${query}`));
      expect(res.status).toBe(200);
      return (res.body.articles as Json[]).map((a) => a.id);
    };
    expect(await ids('')).toEqual([espresso.id, lager.id]);
    expect(await ids(`?articleGroupId=${beer}`)).toEqual([lager.id]);

    const pageOne = await call('GET', tokenA, catalog(cafe, 'articles?limit=1'));
    const pageTwo = await call(
      'GET',
      tokenA,
      catalog(cafe, `articles?limit=1&cursor=${String(pageOne.body.nextCursor)}`),
    );
    expect((pageTwo.body.articles as Json[]).map((a) => a.id)).toEqual([lager.id]);
  });

  it('refuses malformed, unknown and conflicting input with distinct answers', async () => {
    const coffee = await group('Kava');
    const closedGroup = await group('Zatvoreno');
    await call('POST', tokenA, catalog(cafe, `article-groups/${closedGroup}/deactivate`), {});
    await created(tokenA, catalog(cafe, 'articles'), articleBody(coffee));

    await expectAnswers('POST', catalog(cafe, 'articles'), [
      [articleBody(coffee, { price: { amount: -1, currency: 'EUR' } }), 400, 'invalid_body'],
      [articleBody(coffee, { price: { amount: 1.5, currency: 'EUR' } }), 400, 'invalid_body'],
      [articleBody(coffee, { price: 180 }), 400, 'invalid_body'],
      [articleBody(coffee, { price: { amount: 180, currency: 'XXX' } }), 400, 'invalid_body'],
      [articleBody(coffee, { legalEntityId }), 400, 'invalid_body'], // never sent by a caller
      [articleBody('nope'), 400, 'invalid_article_group_id'],
      [articleBody(coffee, { taxClassId: 'nope' }), 400, 'invalid_tax_class_id'],
      [articleBody(MISSING_UUID, { name: 'Novo' }), 404, 'article_group_not_found'],
      [articleBody(coffee, { name: 'Novo', taxClassId: MISSING_UUID }), 404, 'tax_class_not_found'],
      [articleBody(closedGroup, { name: 'Novo' }), 409, 'ArticleGroupInactive'],
      [articleBody(coffee, { name: 'ESPRESSO' }), 409, 'ArticleNameAlreadyExists'],
    ]);

    const bad = await call('GET', tokenA, catalog(cafe, 'articles?articleGroupId=nope'));
    expect([bad.status, bad.body.error]).toEqual([400, 'invalid_article_group_id']);
  });

  it('deactivates an article, refuses edits while inactive, and never deletes', async () => {
    const coffee = await group('Kava');
    const espresso = await created(tokenA, catalog(cafe, 'articles'), articleBody(coffee));
    const url = catalog(cafe, `articles/${String(espresso.id)}`);

    const off = await call('POST', tokenA, `${url}/deactivate`, { reason: 'off the menu' });
    expect([off.status, off.body.isActive]).toEqual([200, false]);
    expect((await call('GET', tokenA, catalog(cafe, 'articles'))).body.articles).toEqual([]);

    await expectAnswers('PATCH', url, [
      [{ price: { amount: 1, currency: 'EUR' } }, 409, 'CannotUpdateInactiveArticle'],
    ]);
    expect((await call('POST', tokenA, `${url}/reactivate`, {})).body.isActive).toBe(true);
    expect((await call('DELETE', tokenA, url)).status).toBe(404);
  });
});

describe('catalog boundaries over HTTP', () => {
  it("does not find one venue's group or article under another venue's path", async () => {
    await call('POST', tokenA, `/v1/business-units/${hotel}/modules/catalog/enable`, {});
    const coffee = await group('Kava');
    const espresso = await created(tokenA, catalog(cafe, 'articles'), articleBody(coffee));

    const answers = [
      await call('GET', tokenA, catalog(hotel, `article-groups/${coffee}`)),
      await call('GET', tokenA, catalog(hotel, `articles/${String(espresso.id)}`)),
      await call('PATCH', tokenA, catalog(hotel, `articles/${String(espresso.id)}`), {
        name: 'x',
      }),
      await call('POST', tokenA, catalog(hotel, `articles/${String(espresso.id)}/deactivate`), {}),
      // An article in the hotel that points at the cafe's group.
      await call('POST', tokenA, catalog(hotel, 'articles'), articleBody(coffee)),
    ];
    expect(answers.map((a) => a.status)).toEqual([404, 404, 404, 404, 404]);
    expect((await call('GET', tokenA, catalog(hotel, 'articles'))).body.articles).toEqual([]);
  });

  it("keeps a closed venue's catalog readable and refuses changes to it", async () => {
    const coffee = await group('Kava');
    const espresso = await created(tokenA, catalog(cafe, 'articles'), articleBody(coffee));
    const off = await call('POST', tokenA, `/v1/business-units/${cafe}/deactivate`, {});
    expect(off.status).toBe(200);

    const read = await call('GET', tokenA, catalog(cafe, 'articles'));
    expect((read.body.articles as Json[]).map((a) => a.id)).toEqual([espresso.id]);

    await expectAnswers('POST', catalog(cafe, 'article-groups'), [
      [{ name: 'Novo' }, 409, 'BusinessUnitInactive'],
    ]);
    await expectAnswers('PATCH', catalog(cafe, `articles/${String(espresso.id)}`), [
      [{ price: { amount: 1, currency: 'EUR' } }, 409, 'BusinessUnitInactive'],
    ]);
  });

  it('shows another tenant nothing of it', async () => {
    const coffee = await group('Kava');
    const espresso = await created(tokenA, catalog(cafe, 'articles'), articleBody(coffee));

    const answers = [
      await call('GET', tokenB, catalog(cafe, 'article-groups')),
      await call('GET', tokenB, catalog(cafe, `articles/${String(espresso.id)}`)),
      await call('POST', tokenB, catalog(cafe, 'article-groups'), { name: 'Tuđe' }),
      await call('PATCH', tokenB, catalog(cafe, `articles/${String(espresso.id)}`), { name: 'x' }),
    ];
    expect(answers.map((a) => [a.status, a.body.error])).toEqual(
      Array.from({ length: 4 }, () => [404, 'business_unit_not_found']),
    );

    // Tenant B's own venue cannot use tenant A's tax class.
    const theirLe = await created(tokenB, '/v1/legal-entities', { name: 'B Co', oib: OIB_RAW_B });
    const theirUnit = await created(tokenB, '/v1/business-units', {
      legalEntityId: theirLe.id,
      name: 'B bar',
      industry: 'cafe',
    });
    const theirGroup = await created(tokenB, catalog(String(theirUnit.id), 'article-groups'), {
      name: 'Kava',
    });
    const cross = await call(
      'POST',
      tokenB,
      catalog(String(theirUnit.id), 'articles'),
      articleBody(String(theirGroup.id)),
    );
    expect([cross.status, cross.body.error]).toEqual([404, 'tax_class_not_found']);
  });
});
