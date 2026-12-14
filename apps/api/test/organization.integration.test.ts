import { type Database, tenants, userTenantAccess } from '@bi/db';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

/**
 * GET /v1/organization over HTTP: the tenant, its legal entities and its
 * business units as one tree. The ordering rules are covered in depth by
 * build-organization.test.ts; this file covers what needs the database:
 * the tenant's name, real units and outlets, what an inactive node does
 * to the answer, and tenant isolation.
 */

const TENANT_A = '00000000-0000-0000-0000-00000000bc01';
const TENANT_B = '00000000-0000-0000-0000-00000000bc02';
const USER_A = '00000000-0000-0000-0000-0000000bc0a1';
const USER_B = '00000000-0000-0000-0000-0000000bc0a2';

const OIB_1 = '18683136487';
const OIB_2 = '12345678903';

type Json = Record<string, unknown>;
type OrganizationBody = {
  group: { id: string; name: string };
  legalEntities: { id: string; name: string; oib: string; isActive: boolean }[];
  businessUnits: {
    id: string;
    legalEntityId: string;
    parentUnitId: string | null;
    name: string;
    industry: string;
    city: string | null;
    address: string | null;
    businessDayStartHour: number;
    isActive: boolean;
  }[];
};

let app: FastifyInstance;
let serviceDb: Database;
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
  ({ app, serviceDb, superuserDb } = await buildTestApp());

  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'Organization Test Group A' },
      { id: TENANT_B, name: 'Organization Test Group B' },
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
  method: 'GET' | 'POST',
  token: string | null,
  url: string,
  payload?: Json,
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

async function created(token: string, url: string, payload: Json): Promise<string> {
  const res = await send<{ id: string }>('POST', token, url, payload);
  if (res.status !== 201) {
    throw new Error(`fixture POST ${url} answered ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body.id;
}

const legalEntity = (token: string, name: string, oib: string) =>
  created(token, '/v1/legal-entities', { name, oib });

const unit = (token: string, legalEntityId: string, name: string, extra: Json = {}) =>
  created(token, '/v1/business-units', { legalEntityId, name, industry: 'cafe', ...extra });

const deactivate = (id: string) => send('POST', tokenA, `/v1/business-units/${id}/deactivate`, {});

const organization = (token: string) => send<OrganizationBody>('GET', token, '/v1/organization');

describe('GET /v1/organization', () => {
  it('rejects a request without a token', async () => {
    const res = await send('GET', null, '/v1/organization');
    expect(res.status).toBe(401);
  });

  it('answers with the group alone for a tenant that has set nothing up', async () => {
    const res = await organization(tokenA);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      group: { id: TENANT_A, name: 'Organization Test Group A' },
      legalEntities: [],
      businessUnits: [],
    });
  });

  it('returns companies by name, and under each its units with outlets after their parent', async () => {
    // Created in an order that is not the order of the answer.
    const hotels = await legalEntity(tokenA, 'Hoteli d.o.o.', OIB_1);
    const bars = await legalEntity(tokenA, 'Barovi d.o.o.', OIB_2);
    const club = await unit(tokenA, bars, 'Noćni klub Aurora', {
      industry: 'nightclub',
      city: 'Osijek',
      address: 'Županijska 12',
      businessDayStartHour: 18,
    });
    const hotel = await unit(tokenA, hotels, 'Hotel Dunav', { industry: 'hotel' });
    const restaurant = await unit(tokenA, hotels, 'Restoran Dunav', {
      industry: 'restaurant',
      parentUnitId: hotel,
    });
    const camp = await unit(tokenA, hotels, 'Auto kamp Drava', { industry: 'hotel' });
    const lobbyBar = await unit(tokenA, hotels, 'Lobby bar', { parentUnitId: hotel });
    const cafe = await unit(tokenA, bars, 'Caffe bar Centar');

    const res = await organization(tokenA);

    expect(res.status).toBe(200);
    expect(res.body.group).toEqual({ id: TENANT_A, name: 'Organization Test Group A' });
    expect(res.body.legalEntities).toEqual([
      { id: bars, name: 'Barovi d.o.o.', oib: OIB_2, isActive: true },
      { id: hotels, name: 'Hoteli d.o.o.', oib: OIB_1, isActive: true },
    ]);
    expect(res.body.businessUnits.map((u) => [u.id, u.legalEntityId, u.parentUnitId])).toEqual([
      [cafe, bars, null],
      [club, bars, null],
      [camp, hotels, null],
      [hotel, hotels, null],
      [lobbyBar, hotels, hotel],
      [restaurant, hotels, hotel],
    ]);
    // One unit in full: exactly these fields, nothing else.
    expect(res.body.businessUnits[1]).toEqual({
      id: club,
      legalEntityId: bars,
      parentUnitId: null,
      name: 'Noćni klub Aurora',
      industry: 'nightclub',
      city: 'Osijek',
      address: 'Županijska 12',
      businessDayStartHour: 18,
      isActive: true,
    });
  });

  it('leaves out a deactivated unit, unless an active outlet is still inside it', async () => {
    const hotels = await legalEntity(tokenA, 'Hoteli d.o.o.', OIB_1);
    const hotel = await unit(tokenA, hotels, 'Hotel Dunav', { industry: 'hotel' });
    const restaurant = await unit(tokenA, hotels, 'Restoran Dunav', { parentUnitId: hotel });
    const lobbyBar = await unit(tokenA, hotels, 'Lobby bar', { parentUnitId: hotel });
    const terrace = await unit(tokenA, hotels, 'Ljetna terasa');

    await deactivate(terrace);
    await deactivate(lobbyBar);
    await deactivate(hotel);

    const withOpenOutlet = await organization(tokenA);
    expect(withOpenOutlet.body.businessUnits.map((u) => [u.id, u.isActive])).toEqual([
      [hotel, false],
      [restaurant, true],
    ]);

    // Once its last open outlet closes, the closed hotel goes too. The
    // company stays: it is active whether or not it has venues.
    await deactivate(restaurant);
    const allClosed = await organization(tokenA);
    expect(allClosed.body.businessUnits).toEqual([]);
    expect(allClosed.body.legalEntities.map((le) => le.id)).toEqual([hotels]);
  });

  it('keeps an inactive legal entity only while a listed unit belongs to it', async () => {
    const hotels = await legalEntity(tokenA, 'Hoteli d.o.o.', OIB_1);
    const bars = await legalEntity(tokenA, 'Barovi d.o.o.', OIB_2);
    await unit(tokenA, hotels, 'Hotel Dunav', { industry: 'hotel' });
    // No service deactivates a legal entity yet; the column is set directly.
    await superuserDb.execute(
      sql`update app.legal_entities set is_active = false, deactivated_at = now()
          where id in (${hotels}, ${bars})`,
    );

    const res = await organization(tokenA);

    expect(res.body.legalEntities).toEqual([
      { id: hotels, name: 'Hoteli d.o.o.', oib: OIB_1, isActive: false },
    ]);
    expect(res.body.businessUnits.map((u) => u.name)).toEqual(['Hotel Dunav']);
  });

  it('shows each tenant its own organization only', async () => {
    const mine = await legalEntity(tokenA, 'A d.o.o.', OIB_1);
    await unit(tokenA, mine, 'Caffe bar Centar');
    const theirs = await legalEntity(tokenB, 'B d.o.o.', OIB_1);
    const theirUnit = await unit(tokenB, theirs, 'Restoran Stari grad', {
      industry: 'restaurant',
    });

    const res = await organization(tokenB);

    expect(res.body.group).toEqual({ id: TENANT_B, name: 'Organization Test Group B' });
    expect(res.body.legalEntities.map((le) => le.id)).toEqual([theirs]);
    expect(res.body.businessUnits.map((u) => u.id)).toEqual([theirUnit]);
  });
});
