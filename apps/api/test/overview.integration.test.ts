import { type Database, tenants, userTenantAccess } from '@bi/db';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

const TENANT_A = '00000000-0000-0000-0000-00000000af01';
const TENANT_B = '00000000-0000-0000-0000-00000000af02';
const USER_A = '00000000-0000-0000-0000-0000000af0a1';
const USER_B = '00000000-0000-0000-0000-0000000af0a2';

const OIB_RAW_ONE = '18683136487';
const OIB_RAW_TWO = '12345678903';
const MISSING_UUID = '00000000-0000-0000-0000-0000000000aa';

let app: FastifyInstance;
let serviceDb: Database;
let superuserDb: Database;
let tokenA: string;
let tokenB: string;

type Json = Record<string, unknown>;

/** One company with the four accounts a sale and a cost need. */
type Company = { id: string; cash: string; revenue: string; vat: string; expense: string };

let hospitality: Company;
let construction: Company;
let cafe: string;
let restaurant: string;
let site: string;

async function cleanupTestData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    for (const table of [
      'transaction_legs',
      'transactions',
      'business_unit_modules',
      'business_units',
      'accounts',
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
  method: 'GET' | 'POST',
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

async function created(url: string, payload: Json): Promise<Json> {
  const res = await call('POST', tokenA, url, payload);
  if (res.status !== 201) {
    throw new Error(`fixture POST ${url} answered ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

async function company(name: string, oib: string): Promise<Company> {
  const le = await created('/v1/legal-entities', { name, oib });
  const id = String(le.id);
  const account = async (code: string, accountType: string) =>
    String(
      (
        await created('/v1/accounts', {
          legalEntityId: id,
          code,
          name: `Account ${code}`,
          accountType,
        })
      ).id,
    );
  return {
    id,
    cash: await account('1000', 'asset'),
    revenue: await account('7500', 'revenue'),
    vat: await account('2400', 'liability'),
    expense: await account('4000', 'expense'),
  };
}

async function businessUnit(legalEntityId: string, name: string): Promise<string> {
  return String(
    (await created('/v1/business-units', { legalEntityId, name, industry: 'cafe' })).id,
  );
}

/** A cash sale: the guest pays net plus tax; every leg carries the unit tag, if any. */
async function sale(
  co: Company,
  on: string,
  net: number,
  tax: number,
  unitId: string | null,
): Promise<void> {
  const tags = unitId === null ? {} : { 'org.unit_id': unitId };
  await created('/v1/transactions', {
    legalEntityId: co.id,
    effectiveDate: on,
    currency: 'EUR',
    sourceKind: 'adjustment',
    legs: [
      { accountId: co.cash, direction: 'debit', amount: net + tax, tags },
      { accountId: co.revenue, direction: 'credit', amount: net, tags },
      ...(tax > 0 ? [{ accountId: co.vat, direction: 'credit', amount: tax, tags }] : []),
    ],
  });
}

/** A cost paid in cash. */
async function cost(co: Company, on: string, amount: number, unitId: string | null): Promise<void> {
  const tags = unitId === null ? {} : { 'org.unit_id': unitId };
  await created('/v1/transactions', {
    legalEntityId: co.id,
    effectiveDate: on,
    currency: 'EUR',
    sourceKind: 'adjustment',
    legs: [
      { accountId: co.expense, direction: 'debit', amount, tags },
      { accountId: co.cash, direction: 'credit', amount, tags },
    ],
  });
}

function overviewUrl(params: Record<string, string>): string {
  return `/v1/overview?${new URLSearchParams(params).toString()}`;
}

const SPRING = { from: '2026-03-01', to: '2026-04-30', granularity: 'month' };

/** A line's figures as `[revenue, expenses, result]`, assuming one currency. */
function totalsOf(line: Json | undefined): unknown {
  const totals = (line?.totals ?? []) as Json[];
  return totals.map((t) => [t.currency, t.revenue, t.expenses, t.result]);
}

beforeAll(async () => {
  ({ app, serviceDb, superuserDb } = await buildTestApp());

  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'Overview Test Tenant A' },
      { id: TENANT_B, name: 'Overview Test Tenant B' },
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
  hospitality = await company('Ugostiteljstvo d.o.o.', OIB_RAW_ONE);
  construction = await company('Gradnja d.o.o.', OIB_RAW_TWO);
  cafe = await businessUnit(hospitality.id, 'Caffe bar');
  restaurant = await businessUnit(hospitality.id, 'Restoran');
  site = await businessUnit(construction.id, 'Gradilište');
});

describe('GET /v1/overview', () => {
  it('shows every business of the owner side by side', async () => {
    await sale(hospitality, '2026-03-15', 1000, 250, cafe);
    await cost(hospitality, '2026-03-20', 300, cafe);
    await sale(hospitality, '2026-04-02', 500, 125, cafe);
    await sale(hospitality, '2026-03-15', 4000, 1000, restaurant);
    await sale(construction, '2026-04-01', 60000, 15000, site);
    await cost(construction, '2026-04-10', 45000, site);

    const res = await call('GET', tokenA, overviewUrl(SPRING));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      from: '2026-03-01',
      to: '2026-04-30',
      granularity: 'month',
      legalEntityId: null,
      periods: ['2026-03-01', '2026-04-01'],
      unassigned: [],
    });

    const lines = res.body.businessUnits as Json[];
    expect(lines.map((l) => (l.businessUnit as Json).name)).toEqual([
      'Caffe bar',
      'Gradilište',
      'Restoran',
    ]);
    expect(lines[0]).toEqual({
      businessUnit: {
        id: cafe,
        name: 'Caffe bar',
        legalEntityId: hospitality.id,
        industry: 'cafe',
        parentUnitId: null,
        isActive: true,
      },
      // Revenue is without the tax the guest paid.
      totals: [{ currency: 'EUR', revenue: 1500, expenses: 300, result: 1200 }],
      periods: [
        { period: '2026-03-01', currency: 'EUR', revenue: 1000, expenses: 300, result: 700 },
        { period: '2026-04-01', currency: 'EUR', revenue: 500, expenses: 0, result: 500 },
      ],
      // No rooms, so no room nights.
      roomNights: null,
    });
    expect(totalsOf(lines[1])).toEqual([['EUR', 60000, 45000, 15000]]);
    expect(totalsOf(lines[2])).toEqual([['EUR', 4000, 0, 4000]]);

    expect(res.body.totals).toEqual([
      { currency: 'EUR', revenue: 65500, expenses: 45300, result: 20200 },
    ]);
  });

  it('lists a business unit with nothing posted, and every period of the range', async () => {
    await sale(hospitality, '2026-03-15', 1000, 250, cafe);

    const res = await call(
      'GET',
      tokenA,
      overviewUrl({ from: '2026-03-14', to: '2026-03-16', granularity: 'day' }),
    );
    expect(res.body.periods).toEqual(['2026-03-14', '2026-03-15', '2026-03-16']);

    const lines = res.body.businessUnits as Json[];
    expect(lines).toHaveLength(3);
    expect(lines[0]?.periods).toEqual([
      { period: '2026-03-15', currency: 'EUR', revenue: 1000, expenses: 0, result: 1000 },
    ]);
    expect(lines[2]).toMatchObject({ businessUnit: { name: 'Restoran' }, totals: [], periods: [] });
  });

  it('reports what names no business unit as unassigned, so a company still adds up', async () => {
    await sale(hospitality, '2026-03-15', 1000, 250, cafe);
    await cost(hospitality, '2026-03-10', 900, null); // rent, not assigned to a venue
    await sale(hospitality, '2026-03-11', 7, 0, MISSING_UUID); // a tag that names nothing
    await sale(hospitality, '2026-03-12', 30, 0, site); // a unit of the other company
    await cost(construction, '2026-04-05', 10, null);

    const res = await call('GET', tokenA, overviewUrl(SPRING));
    const unassigned = res.body.unassigned as Json[];
    const byCompany = new Map(unassigned.map((l) => [l.legalEntityId, totalsOf(l)]));

    expect(unassigned).toHaveLength(2);
    expect(byCompany.get(hospitality.id)).toEqual([['EUR', 37, 900, -863]]);
    expect(byCompany.get(construction.id)).toEqual([['EUR', 0, 10, -10]]);

    // The site got nothing from the mis-tagged sale.
    const siteLine = (res.body.businessUnits as Json[]).find(
      (l) => (l.businessUnit as Json).id === site,
    );
    expect(totalsOf(siteLine)).toEqual([]);

    expect(res.body.totals).toEqual([
      { currency: 'EUR', revenue: 1037, expenses: 910, result: 127 },
    ]);
  });

  it('can be narrowed to one company', async () => {
    await sale(hospitality, '2026-03-15', 1000, 250, cafe);
    await cost(hospitality, '2026-03-10', 900, null);
    await sale(construction, '2026-04-01', 60000, 15000, site);

    const res = await call(
      'GET',
      tokenA,
      overviewUrl({ ...SPRING, legalEntityId: construction.id }),
    );
    expect(res.body.legalEntityId).toBe(construction.id);
    expect((res.body.businessUnits as Json[]).map((l) => (l.businessUnit as Json).id)).toEqual([
      site,
    ]);
    expect(res.body.unassigned).toEqual([]);
    expect(res.body.totals).toEqual([
      { currency: 'EUR', revenue: 60000, expenses: 0, result: 60000 },
    ]);
  });

  it('leaves out a closed business unit unless it has figures in the range', async () => {
    const closed = await businessUnit(hospitality.id, 'Zatvoreno');
    await sale(hospitality, '2026-03-15', 200, 50, closed);
    const off = await call('POST', tokenA, `/v1/business-units/${closed}/deactivate`, {});
    expect(off.status).toBe(200);

    const ids = async (params: Record<string, string>) => {
      const res = await call('GET', tokenA, overviewUrl(params));
      return (res.body.businessUnits as Json[]).map((l) => (l.businessUnit as Json).id);
    };

    expect(await ids(SPRING)).toContain(closed);
    expect(await ids({ from: '2026-05-01', to: '2026-05-31', granularity: 'month' })).not.toContain(
      closed,
    );
  });

  it('counts a reversal on its own date', async () => {
    await sale(hospitality, '2026-03-15', 1000, 250, cafe);
    const list = await call('GET', tokenA, '/v1/transactions');
    const original = (list.body.transactions as Json[])[0];
    const reversal = await call(
      'POST',
      tokenA,
      `/v1/transactions/${String(original?.id)}/reverse`,
      {
        effectiveDate: '2026-04-03',
      },
    );
    expect(reversal.status).toBe(201);

    const res = await call('GET', tokenA, overviewUrl(SPRING));
    const cafeLine = (res.body.businessUnits as Json[])[0];
    expect(cafeLine?.periods).toEqual([
      { period: '2026-03-01', currency: 'EUR', revenue: 1000, expenses: 0, result: 1000 },
      { period: '2026-04-01', currency: 'EUR', revenue: -1000, expenses: 0, result: -1000 },
    ]);
    expect(totalsOf(cafeLine)).toEqual([['EUR', 0, 0, 0]]);
  });

  it('shows another tenant none of it', async () => {
    await sale(hospitality, '2026-03-15', 1000, 250, cafe);
    await cost(hospitality, '2026-03-10', 900, null);

    const res = await call('GET', tokenB, overviewUrl(SPRING));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ businessUnits: [], unassigned: [], totals: [] });

    const narrowed = await call(
      'GET',
      tokenB,
      overviewUrl({ ...SPRING, legalEntityId: hospitality.id }),
    );
    expect(narrowed.body).toMatchObject({ businessUnits: [], unassigned: [], totals: [] });
  });

  it('answers 400 for a malformed or oversized request, and 401 without a token', async () => {
    const cases: Array<[Record<string, string>, string, string | undefined]> = [
      [{ from: '2026-03-01', to: '2026-03-31' }, 'invalid_query', undefined], // no granularity
      [{ to: '2026-03-31', granularity: 'day' }, 'invalid_query', undefined], // no from
      [{ ...SPRING, granularity: 'week' }, 'invalid_query', undefined],
      [{ ...SPRING, from: '2026-02-30' }, 'invalid_query', undefined],
      [{ ...SPRING, legalEntityId: 'nope' }, 'invalid_legal_entity_id', undefined],
      [
        { from: '2026-04-01', to: '2026-03-01', granularity: 'day' },
        'invalid_range',
        'from_after_to',
      ],
      [{ from: '2025-01-01', to: '2026-12-31', granularity: 'day' }, 'invalid_range', 'too_long'],
      [{ from: '2010-01-01', to: '2026-12-31', granularity: 'month' }, 'invalid_range', 'too_long'],
    ];
    for (const [params, error, reason] of cases) {
      const res = await call('GET', tokenA, overviewUrl(params));
      expect([JSON.stringify(params), res.status, res.body.error, res.body.reason]).toEqual([
        JSON.stringify(params),
        400,
        error,
        reason,
      ]);
    }

    // A full year of days and ten years of months are allowed.
    const year = await call(
      'GET',
      tokenA,
      overviewUrl({ from: '2026-01-01', to: '2026-12-31', granularity: 'day' }),
    );
    expect(year.status).toBe(200);
    expect(year.body.periods).toHaveLength(365);

    const anonymous = await app.inject({ method: 'GET', url: overviewUrl(SPRING) });
    expect(anonymous.statusCode).toBe(401);
  });
});
