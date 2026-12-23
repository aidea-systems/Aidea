import {
  type BusinessUnitId,
  type LegalEntityId,
  isOk,
  runWithTenantContext,
  unsafeBusinessUnitId,
  unsafeLegalEntityId,
} from '@bi/core';
import { type Database, tenants, userTenantAccess } from '@bi/db';
import { legalEntityLookup } from '@bi/financial';
import { type AccessGrant, type GrantPlace, grantRole, revokeGrant } from '@bi/org';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RoleId, accessRoles } from '../src/access.js';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

/**
 * Roles over HTTP (ADR 0026): what each role may call, how far a grant
 * at the group, a company or a venue reaches, and what the two filtered
 * reads return.
 *
 * One organisation is built once and only read from, apart from the
 * grants a test makes for itself:
 *
 *   Hoteli d.o.o.      Hotel Dunav  (hotel)   with the Lobby bar inside it
 *                      Caffe Centar (cafe)
 *   Klubovi d.o.o.     Klub         (nightclub)
 *
 * A request is "let through" when the access check did not refuse it.
 * What the handler then answers (200, or 400 for an empty body) is not
 * this file's business, so a probe is judged by one thing: whether the
 * answer is `403 not_permitted`.
 */

const TENANT = '00000000-0000-0000-0000-00000000a401';
const OTHER_TENANT = '00000000-0000-0000-0000-00000000a402';

const OWNER = '00000000-0000-0000-0000-0000000a40a1';
const FINANCE = '00000000-0000-0000-0000-0000000a40a2';
const MANAGER = '00000000-0000-0000-0000-0000000a40a3';
const RECEPTION = '00000000-0000-0000-0000-0000000a40a4';
const HOUSEKEEPER = '00000000-0000-0000-0000-0000000a40a5';
const TABLET = '00000000-0000-0000-0000-0000000a40a6';
const NOBODY = '00000000-0000-0000-0000-0000000a40a7';
const MANAGER_OF_ALL = '00000000-0000-0000-0000-0000000a40a8';
const BARTENDER = '00000000-0000-0000-0000-0000000a40a9';
const TEMP = '00000000-0000-0000-0000-0000000a40aa';
const TECHNICIAN = '00000000-0000-0000-0000-0000000a40ab';
const OUTSIDER = '00000000-0000-0000-0000-0000000a40b1';

const EVERYONE = [
  OWNER,
  FINANCE,
  MANAGER,
  RECEPTION,
  HOUSEKEEPER,
  TABLET,
  NOBODY,
  MANAGER_OF_ALL,
  BARTENDER,
  TEMP,
  TECHNICIAN,
];

const OIB_1 = '18683136487';
const OIB_2 = '12345678903';
const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';

type Json = Record<string, unknown>;
type Answer = { status: number; body: Json };

let app: FastifyInstance;
let serviceDb: Database;
let userDb: Database;
let superuserDb: Database;

let hotels: string;
let clubs: string;
let hotel: string;
let lobbyBar: string;
let cafe: string;
let club: string;

const tokens = new Map<string, string>();
const tokenOf = (userId: string): string => {
  const token = tokens.get(userId);
  if (token === undefined) throw new Error(`no token for ${userId}`);
  return token;
};

async function cleanupTestData(db: Database): Promise<void> {
  const tenantList = `('${TENANT}', '${OTHER_TENANT}')`;
  await db.transaction(async (tx) => {
    for (const table of [
      // Every grant of these tenants, the owners' included: this file
      // hands each one out itself.
      'access_grants',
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

async function send(
  userId: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  payload?: Json,
): Promise<Answer> {
  const headers: Record<string, string> = { authorization: `Bearer ${tokenOf(userId)}` };
  const res = await app.inject(
    payload === undefined
      ? { method, url, headers }
      : { method, url, headers: { ...headers, 'content-type': 'application/json' }, payload },
  );
  return { status: res.statusCode, body: res.json() as Json };
}

async function created(url: string, payload: Json): Promise<string> {
  const res = await send(OWNER, 'POST', url, payload);
  if (res.status !== 201) {
    throw new Error(`fixture POST ${url} answered ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return String(res.body.id);
}

const asOwner = <T>(fn: () => Promise<T>): Promise<T> =>
  runWithTenantContext({ tenantId: TENANT, userId: OWNER, roles: [] }, fn);

const grantDeps = { roles: accessRoles, legalEntities: legalEntityLookup };

async function give(userId: string, roleId: RoleId, place: GrantPlace): Promise<AccessGrant> {
  const r = await asOwner(() => grantRole(userDb, grantDeps, { userId, roleId, place }));
  if (!isOk(r)) throw new Error(`fixture grant: ${JSON.stringify(r.error)}`);
  return r.value;
}

const atUnit = (id: string, withOutlets = false): GrantPlace => ({
  kind: 'unit',
  businessUnitId: unsafeBusinessUnitId(id) satisfies BusinessUnitId,
  withOutlets,
});
const atCompany = (id: string): GrantPlace => ({
  kind: 'company',
  legalEntityId: unsafeLegalEntityId(id) satisfies LegalEntityId,
});

/** Was the request refused by the access check? If so, for which permission. */
const refusedFor = (answer: Answer): string | null =>
  answer.status === 403 && answer.body.error === 'not_permitted'
    ? String(answer.body.permission)
    : null;

const U = (unitId: string, rest: string) => `/v1/business-units/${unitId}/${rest}`;

beforeAll(async () => {
  ({ app, serviceDb, userDb, superuserDb } = await buildTestApp());

  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT, name: 'Access Test Group' },
      { id: OTHER_TENANT, name: 'Access Test Other Group' },
    ])
    .onConflictDoNothing();
  for (const row of [
    ...EVERYONE.map((userId) => ({ userId, tenantId: TENANT })),
    { userId: OUTSIDER, tenantId: OTHER_TENANT },
  ]) {
    await serviceDb
      .insert(userTenantAccess)
      .values({ ...row, roles: [], isActive: true })
      .onConflictDoUpdate({
        target: [userTenantAccess.userId, userTenantAccess.tenantId],
        set: { isActive: true },
      });
  }
  await cleanupTestData(superuserDb);
  await ensureOwnerAtGroup(serviceDb, { userId: OWNER, tenantId: TENANT, isActive: true });
  await ensureOwnerAtGroup(serviceDb, { userId: OUTSIDER, tenantId: OTHER_TENANT, isActive: true });

  await app.ready();
  for (const userId of [...EVERYONE, OUTSIDER]) {
    tokens.set(userId, await signTestJwt(userId));
  }

  hotels = await created('/v1/legal-entities', { name: 'Hoteli d.o.o.', oib: OIB_1 });
  clubs = await created('/v1/legal-entities', { name: 'Klubovi d.o.o.', oib: OIB_2 });
  const venue = (legalEntityId: string, name: string, industry: string, extra: Json = {}) =>
    created('/v1/business-units', { legalEntityId, name, industry, ...extra });
  hotel = await venue(hotels, 'Hotel Dunav', 'hotel');
  lobbyBar = await venue(hotels, 'Lobby bar', 'cafe', { parentUnitId: hotel });
  cafe = await venue(hotels, 'Caffe Centar', 'cafe');
  club = await venue(clubs, 'Klub', 'nightclub');

  await give(FINANCE, 'finance', atCompany(hotels));
  await give(MANAGER, 'general-manager', atUnit(hotel, true));
  await give(RECEPTION, 'front-office', atUnit(hotel));
  await give(HOUSEKEEPER, 'housekeeping', atUnit(hotel));
  await give(TABLET, 'till-device', atUnit(cafe));
  await give(MANAGER_OF_ALL, 'unit-manager', { kind: 'group' });
  await give(BARTENDER, 'unit-manager', atUnit(lobbyBar));
  await give(TECHNICIAN, 'maintenance', atUnit(hotel));
});

afterAll(async () => {
  await cleanupTestData(superuserDb);
  await app.close();
});

describe('what each role may call at its venue', () => {
  /**
   * One probe per permission, each a route that permission guards. A
   * POST or PUT is sent with an empty body: let through, the handler
   * answers 400 and writes nothing.
   */
  const probes = (
    unitId: string,
  ): Record<string, [method: 'GET' | 'POST' | 'PUT', url: string]> => ({
    'unit.open': ['GET', `/v1/business-units/${unitId}/modules`],
    'staff.names': ['GET', U(unitId, 'staff-names')],
    'staff.read': ['GET', U(unitId, 'staff')],
    'staff.identify': ['GET', U(unitId, 'staff-sessions/current')],
    'figures.read': ['GET', U(unitId, 'till/trading-day')],
    'catalog.read': ['GET', U(unitId, 'catalog/articles')],
    'catalog.manage': ['POST', U(unitId, 'catalog/articles')],
    'till.registers': ['GET', U(unitId, 'till/registers')],
    'till.receipt.open': ['GET', U(unitId, `till/receipts/${UNKNOWN_ID}`)],
    'till.operate': ['GET', U(unitId, 'till/shifts')],
    'till.setup': ['PUT', U(unitId, 'till/settings')],
    'accommodation.setup': ['GET', U(unitId, 'accommodation/room-types')],
    'reception.read': ['GET', U(unitId, 'accommodation/front-desk')],
    'reception.write': ['POST', U(unitId, 'accommodation/reservations')],
    'housekeeping.read': ['GET', U(unitId, 'accommodation/housekeeping')],
    'housekeeping.write': [
      'POST',
      U(unitId, `accommodation/housekeeping/tasks/${UNKNOWN_ID}/start`),
    ],
    'housekeeping.mine': ['GET', U(unitId, 'accommodation/housekeeping/mine')],
    'minibar.record': ['GET', U(unitId, 'accommodation/minibar/rooms')],
    'found-items.report': ['POST', U(unitId, 'accommodation/found-items')],
    'found-items.manage': ['GET', U(unitId, 'accommodation/found-items')],
    'tasks.read': ['GET', U(unitId, 'tasks/tasks')],
    'tasks.write': ['POST', U(unitId, 'tasks/tasks')],
    'tasks.setup': ['POST', U(unitId, 'tasks/templates')],
    'tasks.mine': ['GET', U(unitId, 'tasks/mine')],
    'faults.report': ['POST', U(unitId, 'tasks/faults')],
    // `handover.all` is asked by no route: it widens what this one reaches (tasks.integration.test.ts).
    'handover.use': ['GET', U(unitId, 'tasks/handover')],
  });

  /** The permissions among the probes that the access check let this user through for. */
  async function letThrough(userId: string, unitId: string): Promise<string[]> {
    const allowed: string[] = [];
    for (const [permission, [method, url]] of Object.entries(probes(unitId))) {
      const answer = await send(userId, method, url, method === 'GET' ? undefined : {});
      const refused = refusedFor(answer);
      if (refused === null) {
        allowed.push(permission);
      } else {
        // A refusal names the permission the route asks: the probe guards what it says it does.
        expect([url, refused]).toEqual([url, permission]);
      }
    }
    return allowed;
  }

  const EVERYTHING_AT_A_HOTEL = Object.keys(probes('x'));

  it('lets the owner and the manager do everything there', async () => {
    expect(await letThrough(OWNER, hotel)).toEqual(EVERYTHING_AT_A_HOTEL);
    expect(await letThrough(MANAGER, hotel)).toEqual(EVERYTHING_AT_A_HOTEL);
  });

  it('lets the front office work the reception, its tasks and its handover, and take a payment, and nothing else', async () => {
    expect(await letThrough(RECEPTION, hotel)).toEqual([
      'unit.open',
      'staff.names',
      'staff.identify',
      'till.registers',
      'till.receipt.open',
      'reception.read',
      'reception.write',
      'minibar.record',
      'found-items.report',
      'found-items.manage',
      'tasks.read',
      'tasks.write',
      'tasks.mine',
      'faults.report',
      'handover.use',
    ]);
  });

  it('lets housekeeping work its own rooms, tasks and handover and report a fault or a found item, and not the board or anything with a guest on it', async () => {
    expect(await letThrough(HOUSEKEEPER, hotel)).toEqual([
      'unit.open',
      'housekeeping.mine',
      'minibar.record',
      // Says that something was found; the list, which names stays, is not theirs.
      'found-items.report',
      'tasks.mine',
      'faults.report',
      'handover.use',
    ]);
  });

  it('lets a technician do their own tasks and handover and report a fault or a found item, and nothing else', async () => {
    expect(await letThrough(TECHNICIAN, hotel)).toEqual([
      'unit.open',
      'found-items.report',
      'tasks.mine',
      'faults.report',
      'handover.use',
    ]);
    expect(await letThrough(TECHNICIAN, cafe)).toEqual([]);
  });

  it('lets finance read figures and nothing of the operations', async () => {
    expect(await letThrough(FINANCE, hotel)).toEqual(['unit.open', 'figures.read']);
  });

  it("lets a till's tablet do a till's work at its venue", async () => {
    const atCafe = await letThrough(TABLET, cafe);

    expect(atCafe).toEqual([
      'unit.open',
      'staff.names',
      'staff.identify',
      'catalog.read',
      'till.registers',
      'till.receipt.open',
      'till.operate',
    ]);
    // Table service is the cafe's and not among the hotel's probes.
    expect(refusedFor(await send(TABLET, 'GET', U(cafe, 'table-service/floor')))).toBeNull();
    expect(refusedFor(await send(TABLET, 'POST', U(cafe, 'table-service/areas'), {}))).toBe(
      'tables.setup',
    );
    expect(await letThrough(TABLET, hotel)).toEqual([]);
  });

  it('lets a user who holds no role do nothing', async () => {
    expect(await letThrough(NOBODY, hotel)).toEqual([]);
  });
});

describe('how far a grant reaches', () => {
  const open = (userId: string, unitId: string) =>
    send(userId, 'GET', `/v1/business-units/${unitId}/modules`);

  it('keeps a grant at a venue to that venue', async () => {
    expect((await open(RECEPTION, hotel)).status).toBe(200);
    expect(refusedFor(await open(RECEPTION, cafe))).toBe('unit.open');
    expect(refusedFor(await open(RECEPTION, club))).toBe('unit.open');
  });

  it('reaches the outlets only when the grant says so', async () => {
    // Both hold their role at the hotel; only the manager's grant is "and its outlets".
    expect((await open(MANAGER, lobbyBar)).status).toBe(200);
    expect(refusedFor(await open(RECEPTION, lobbyBar))).toBe('unit.open');
  });

  it('does not reach the parent from an outlet', async () => {
    expect((await open(BARTENDER, lobbyBar)).status).toBe(200);
    expect(refusedFor(await open(BARTENDER, hotel))).toBe('unit.open');
  });

  it("reaches every venue of a company, and no other company's", async () => {
    for (const unitId of [hotel, lobbyBar, cafe]) {
      expect((await open(FINANCE, unitId)).status).toBe(200);
    }
    expect(refusedFor(await open(FINANCE, club))).toBe('unit.open');
  });

  it('reaches every venue from the group', async () => {
    for (const unitId of [hotel, lobbyBar, cafe, club]) {
      expect((await open(MANAGER_OF_ALL, unitId)).status).toBe(200);
    }
  });

  it('answers 404 for a venue that does not exist and 400 for an id that is not one', async () => {
    const unknown = await open(RECEPTION, UNKNOWN_ID);
    const malformed = await open(RECEPTION, 'not-an-id');

    expect([unknown.status, unknown.body.error]).toEqual([404, 'business_unit_not_found']);
    expect([malformed.status, malformed.body.error]).toEqual([400, 'invalid_business_unit_id']);
  });

  it('is asked before the module switch, so a refusal says nothing about switches', async () => {
    // Table service is off at the hotel. The owner is told so; the receptionist is told only "no".
    const owner = await send(OWNER, 'GET', U(hotel, 'table-service/floor'));
    const reception = await send(RECEPTION, 'GET', U(hotel, 'table-service/floor'));

    expect([owner.status, owner.body.error]).toEqual([403, 'module_not_enabled']);
    expect(refusedFor(reception)).toBe('tables.serve');
  });

  it("gives nothing in another tenant, whatever is held in one's own", async () => {
    const res = await open(OUTSIDER, hotel);

    // An owner there: the check lets them through, and RLS shows them no such venue.
    expect(res.status).toBe(404);
  });
});

describe('what is asked at the group', () => {
  const GROUP_ROUTES: [permission: string, method: 'GET' | 'POST', url: string][] = [
    ['organization.manage', 'GET', '/v1/business-units'],
    ['organization.manage', 'POST', '/v1/legal-entities'],
    ['organization.manage', 'GET', '/v1/presets'],
    ['staff.manage', 'GET', '/v1/staff'],
    ['ledger.read', 'GET', '/v1/accounts'],
    ['ledger.read', 'GET', '/v1/transactions'],
    ['ledger.manage', 'POST', '/v1/transactions'],
    ['ledger.manage', 'POST', '/v1/tax-classes'],
  ];

  it('lets the owner through', async () => {
    for (const [, method, url] of GROUP_ROUTES) {
      const answer = await send(OWNER, method, url, method === 'GET' ? undefined : {});
      expect([url, refusedFor(answer)]).toEqual([url, null]);
    }
  });

  it.each([
    ['a manager at a venue', MANAGER],
    ['finance at a company', FINANCE],
    ['the front office', RECEPTION],
    ["a till's tablet", TABLET],
    ['a user without a role', NOBODY],
  ])('refuses %s', async (_who, userId) => {
    for (const [permission, method, url] of GROUP_ROUTES) {
      const answer = await send(userId, method, url, method === 'GET' ? undefined : {});
      expect([url, refusedFor(answer)]).toEqual([url, permission]);
    }
  });

  it('goes by the role and not by the place: a manager at the group manages no organisation', async () => {
    for (const [permission, method, url] of GROUP_ROUTES) {
      const answer = await send(MANAGER_OF_ALL, method, url, method === 'GET' ? undefined : {});
      expect([url, refusedFor(answer)]).toEqual([url, permission]);
    }
  });

  it("refuses a venue's module switch to its own manager", async () => {
    const res = await send(MANAGER, 'POST', `/v1/business-units/${hotel}/modules/till/disable`, {});

    expect(refusedFor(res)).toBe('organization.manage');
  });
});

describe('GET /v1/me', () => {
  type Me = { userId: string; tenantId: string; grants: Json[] };
  const me = async (userId: string) => (await send(userId, 'GET', '/v1/me')).body as Me;

  it('names the place of each grant as the organisation tree names it', async () => {
    expect(await me(OWNER)).toMatchObject({
      userId: OWNER,
      tenantId: TENANT,
      grants: [{ roleId: 'owner', at: TENANT, withOutlets: false }],
    });
    expect((await me(FINANCE)).grants).toMatchObject([
      { roleId: 'finance', at: hotels, withOutlets: false },
    ]);
    expect((await me(MANAGER)).grants).toMatchObject([
      { roleId: 'general-manager', at: hotel, withOutlets: true },
    ]);
    expect((await me(RECEPTION)).grants).toMatchObject([
      { roleId: 'front-office', at: hotel, withOutlets: false },
    ]);
  });

  it('answers a user who holds nothing, with nothing', async () => {
    const res = await send(NOBODY, 'GET', '/v1/me');

    expect(res.status).toBe(200);
    expect(res.body.grants).toEqual([]);
  });
});

describe('GET /v1/organization', () => {
  type Tree = { legalEntities: { name: string }[]; businessUnits: { name: string }[] };
  async function names(userId: string): Promise<{ companies: string[]; venues: string[] }> {
    const res = await send(userId, 'GET', '/v1/organization');
    expect(res.status).toBe(200);
    const tree = res.body as unknown as Tree;
    return {
      companies: tree.legalEntities.map((entry) => entry.name),
      venues: tree.businessUnits.map((entry) => entry.name),
    };
  }

  it('shows the owner everything', async () => {
    expect(await names(OWNER)).toEqual({
      companies: ['Hoteli d.o.o.', 'Klubovi d.o.o.'],
      venues: ['Caffe Centar', 'Hotel Dunav', 'Lobby bar', 'Klub'],
    });
  });

  it('shows a company grant its company', async () => {
    expect(await names(FINANCE)).toEqual({
      companies: ['Hoteli d.o.o.'],
      venues: ['Caffe Centar', 'Hotel Dunav', 'Lobby bar'],
    });
  });

  it('shows a venue grant the venue, with its outlets only when the grant reaches them', async () => {
    expect(await names(RECEPTION)).toEqual({
      companies: ['Hoteli d.o.o.'],
      venues: ['Hotel Dunav'],
    });
    expect(await names(MANAGER)).toEqual({
      companies: ['Hoteli d.o.o.'],
      venues: ['Hotel Dunav', 'Lobby bar'],
    });
  });

  it('shows an outlet under the venue it is inside, which stays closed to the caller', async () => {
    expect(await names(BARTENDER)).toEqual({
      companies: ['Hoteli d.o.o.'],
      venues: ['Hotel Dunav', 'Lobby bar'],
    });
    expect(refusedFor(await send(BARTENDER, 'GET', `/v1/business-units/${hotel}/modules`))).toBe(
      'unit.open',
    );
  });

  it('refuses a user who holds no role anywhere', async () => {
    expect(refusedFor(await send(NOBODY, 'GET', '/v1/organization'))).toBe('unit.open');
  });
});

describe('GET /v1/overview', () => {
  const OVERVIEW = '/v1/overview?from=2026-12-01&to=2026-12-31&granularity=month';
  type Overview = { businessUnits: { businessUnit: { name: string } }[] };
  async function lines(userId: string): Promise<string[]> {
    const res = await send(userId, 'GET', OVERVIEW);
    expect(res.status).toBe(200);
    return (res.body as unknown as Overview).businessUnits.map((line) => line.businessUnit.name);
  }

  it('lists the venues the caller’s figures reach', async () => {
    expect(await lines(OWNER)).toEqual(['Caffe Centar', 'Hotel Dunav', 'Klub', 'Lobby bar']);
    expect(await lines(FINANCE)).toEqual(['Caffe Centar', 'Hotel Dunav', 'Lobby bar']);
    expect(await lines(MANAGER)).toEqual(['Hotel Dunav', 'Lobby bar']);
  });

  it('gives the exceptions to the owner and the manager, and to nobody else', async () => {
    expect((await send(OWNER, 'GET', '/v1/exceptions')).status).toBe(200);
    expect((await send(MANAGER, 'GET', '/v1/exceptions')).status).toBe(200);
    for (const userId of [RECEPTION, HOUSEKEEPER, FINANCE]) {
      expect(refusedFor(await send(userId, 'GET', '/v1/exceptions'))).toBe('exceptions.read');
    }
  });

  it('refuses a role that reads no figures', async () => {
    expect(refusedFor(await send(RECEPTION, 'GET', OVERVIEW))).toBe('figures.read');
    expect(refusedFor(await send(HOUSEKEEPER, 'GET', OVERVIEW))).toBe('figures.read');
    // The hotel's Today has room revenue in it: the reception keeps its front desk.
    expect(refusedFor(await send(RECEPTION, 'GET', U(hotel, 'accommodation/today')))).toBe(
      'figures.read',
    );
    expect((await send(MANAGER, 'GET', U(hotel, 'accommodation/today'))).status).toBe(200);
    expect(refusedFor(await send(RECEPTION, 'GET', U(hotel, 'accommodation/revenue')))).toBe(
      'figures.read',
    );
    expect((await send(MANAGER, 'GET', U(hotel, 'accommodation/revenue'))).status).toBe(200);
  });
});

describe('a grant that changes', () => {
  it('works from the next request after it is handed out, and stops at the next after it is taken back', async () => {
    const rooms = () => send(TEMP, 'GET', U(hotel, 'accommodation/housekeeping/mine'));
    expect(refusedFor(await rooms())).toBe('housekeeping.mine');

    const grant = await give(TEMP, 'housekeeping', atUnit(hotel));
    expect((await rooms()).status).toBe(200);

    const revoked = await asOwner(() => revokeGrant(userDb, grantDeps, { id: grant.id }));
    expect(isOk(revoked)).toBe(true);
    expect(refusedFor(await rooms())).toBe('housekeeping.mine');
  });
});

describe('the development bypass', () => {
  it('is an owner of everything, and holds no grant', async () => {
    const before = {
      bypass: process.env.BI_DEV_AUTH_BYPASS,
      tenant: process.env.BI_DEV_TENANT_ID,
      user: process.env.BI_DEV_USER_ID,
    };
    process.env.BI_DEV_AUTH_BYPASS = '1';
    process.env.BI_DEV_TENANT_ID = TENANT;
    // A user who, signed in for real, may do nothing.
    process.env.BI_DEV_USER_ID = NOBODY;
    try {
      const me = await app.inject({ method: 'GET', url: '/v1/me' });
      const staff = await app.inject({ method: 'GET', url: '/v1/staff' });

      expect(me.json()).toMatchObject({
        userId: NOBODY,
        grants: [{ id: null, roleId: 'owner', at: TENANT }],
      });
      expect(staff.statusCode).toBe(200);
    } finally {
      process.env.BI_DEV_AUTH_BYPASS = before.bypass ?? '';
      restore('BI_DEV_TENANT_ID', before.tenant);
      restore('BI_DEV_USER_ID', before.user);
    }
  });
});

function restore(name: string, value: string | undefined): void {
  if (value === undefined) {
    Reflect.deleteProperty(process.env, name);
  } else {
    process.env[name] = value;
  }
}
