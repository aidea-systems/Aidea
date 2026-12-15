import { runWithTenantContext } from '@bi/core';
import { type Database, tenants, userTenantAccess } from '@bi/db';
import { ensureUserProfile } from '@bi/org';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ROLES } from '../src/access.js';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

/**
 * Administration > Users over HTTP (ADR 0026, second stage): an owner
 * lists the users, names them, links one to a staff member, hands a
 * role out and takes it back; everyone else is refused, and reads names
 * only if their role says so.
 *
 *   Hoteli d.o.o.   Hotel Dunav (hotel), with the Lobby bar inside it
 *
 * Each test starts from the same four users: the owner, Marta and Ivo
 * who hold nothing, and the owner of another organisation.
 */

const TENANT = '00000000-0000-0000-0000-00000000a501';
const OTHER_TENANT = '00000000-0000-0000-0000-00000000a502';

const OWNER = '00000000-0000-0000-0000-0000000a50a1';
const MARTA = '00000000-0000-0000-0000-0000000a50a2';
const IVO = '00000000-0000-0000-0000-0000000a50a3';
const STRANGER = '00000000-0000-0000-0000-0000000a50a4';
const OUTSIDER = '00000000-0000-0000-0000-0000000a50b1';

const OIB = '18683136487';
const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';

type Json = Record<string, unknown>;
type Answer = { status: number; body: Json };
type Grant = { id: string; userId: string; roleId: string; at: string; withOutlets: boolean };
type User = {
  userId: string;
  name: string | null;
  email: string | null;
  staffMember: { id: string; name: string } | null;
  grants: Grant[];
};

let app: FastifyInstance;
let serviceDb: Database;
let userDb: Database;
let superuserDb: Database;

let company: string;
let hotel: string;
let lobbyBar: string;
let ana: string;
let bruno: string;

const tokens = new Map<string, string>();

async function cleanupTestData(db: Database): Promise<void> {
  const tenantList = `('${TENANT}', '${OTHER_TENANT}')`;
  await db.transaction(async (tx) => {
    for (const table of [
      'access_grants',
      'user_profiles',
      'staff_sessions',
      'staff_business_units',
      'staff_members',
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
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  payload?: unknown,
): Promise<Answer> {
  const token = tokens.get(userId);
  if (token === undefined) throw new Error(`no token for ${userId}`);
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  const res = await app.inject(
    payload === undefined
      ? { method, url, headers }
      : {
          method,
          url,
          headers: { ...headers, 'content-type': 'application/json' },
          payload: JSON.stringify(payload),
        },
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

const profile = (tenantId: string, userId: string, displayName?: string, email?: string) =>
  runWithTenantContext({ tenantId, userId: OWNER, roles: [] }, () =>
    ensureUserProfile(userDb, {
      userId,
      ...(displayName === undefined ? {} : { displayName }),
      ...(email === undefined ? {} : { email }),
    }),
  );

const users = async (as = OWNER): Promise<User[]> =>
  ((await send(as, 'GET', '/v1/users')).body.users ?? []) as User[];
const userOf = async (userId: string): Promise<User> => {
  const user = (await users()).find((entry) => entry.userId === userId);
  if (user === undefined) throw new Error(`user ${userId} is not listed`);
  return user;
};

const give = (userId: string, roleId: string, at: Json, as = OWNER) =>
  send(as, 'POST', `/v1/users/${userId}/grants`, { roleId, at });
const takeBack = (grantId: string, as = OWNER) =>
  send(as, 'POST', `/v1/access-grants/${grantId}/revoke`, {});
const rename = (userId: string, body: unknown, as = OWNER) =>
  send(as, 'PATCH', `/v1/users/${userId}`, body);

const atHotel = (): Json => ({ kind: 'unit', businessUnitId: hotel });
const frontDesk = (as: string) =>
  send(as, 'GET', `/v1/business-units/${hotel}/accommodation/front-desk`);
const refusedFor = (answer: Answer): string | null =>
  answer.status === 403 && answer.body.error === 'not_permitted'
    ? String(answer.body.permission)
    : null;

beforeAll(async () => {
  ({ app, serviceDb, userDb, superuserDb } = await buildTestApp());
  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT, name: 'Users Test Group' },
      { id: OTHER_TENANT, name: 'Users Test Other Group' },
    ])
    .onConflictDoNothing();
  for (const row of [
    ...[OWNER, MARTA, IVO, STRANGER].map((userId) => ({ userId, tenantId: TENANT })),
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
  await app.ready();
  for (const userId of [OWNER, MARTA, IVO, STRANGER, OUTSIDER]) {
    tokens.set(userId, await signTestJwt(userId));
  }
});

afterAll(async () => {
  await cleanupTestData(superuserDb);
  await app.close();
});

beforeEach(async () => {
  await cleanupTestData(superuserDb);
  await ensureOwnerAtGroup(serviceDb, { userId: OWNER, tenantId: TENANT, isActive: true });
  await ensureOwnerAtGroup(serviceDb, { userId: OUTSIDER, tenantId: OTHER_TENANT, isActive: true });
  await profile(TENANT, OWNER, 'Olga Owner', 'olga@example.com');
  await profile(TENANT, MARTA, 'Marta Horvat', 'marta@example.com');
  await profile(TENANT, IVO);
  await profile(OTHER_TENANT, OUTSIDER, 'Someone Else');
  // STRANGER may enter the tenant and has no profile: an id, not a user of it.

  company = await created('/v1/legal-entities', { name: 'Hoteli d.o.o.', oib: OIB });
  hotel = await created('/v1/business-units', {
    legalEntityId: company,
    name: 'Hotel Dunav',
    industry: 'hotel',
  });
  lobbyBar = await created('/v1/business-units', {
    legalEntityId: company,
    name: 'Lobby bar',
    industry: 'cafe',
    parentUnitId: hotel,
  });
  ana = await created('/v1/staff', { name: 'Ana', pin: '4821', businessUnitIds: [hotel] });
  bruno = await created('/v1/staff', { name: 'Bruno', pin: '4821', businessUnitIds: [hotel] });
});

describe('GET /v1/users', () => {
  it('lists every user by name with what they hold, and the roles that can be handed out', async () => {
    const res = await send(OWNER, 'GET', '/v1/users');

    expect(res.status).toBe(200);
    expect(res.body.roles).toEqual(Object.keys(ROLES));
    const listed = res.body.users as User[];
    expect(listed.map((user) => [user.name, user.email, user.staffMember])).toEqual([
      ['Marta Horvat', 'marta@example.com', null],
      ['Olga Owner', 'olga@example.com', null],
      [null, null, null],
    ]);
    expect(listed[1]?.grants).toMatchObject([
      { userId: OWNER, roleId: 'owner', at: TENANT, withOutlets: false },
    ]);
    expect(listed[0]?.grants).toEqual([]);
  });

  it('shows an organisation only its own users', async () => {
    expect((await users(OUTSIDER)).map((user) => user.name)).toEqual(['Someone Else']);
  });
});

describe('handing a role out', () => {
  it('lets the user do what the role includes from their next request', async () => {
    expect(refusedFor(await frontDesk(MARTA))).toBe('reception.read');

    const res = await give(MARTA, 'front-office', atHotel());

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      userId: MARTA,
      roleId: 'front-office',
      at: hotel,
      withOutlets: false,
      revokedAt: null,
    });
    expect((await frontDesk(MARTA)).status).toBe(200);
    expect((await userOf(MARTA)).grants.map((grant) => grant.roleId)).toEqual(['front-office']);
  });

  it('names the place of each kind as the organisation tree names it', async () => {
    const atGroup = await give(MARTA, 'finance', { kind: 'group' });
    const atCompany = await give(MARTA, 'finance', { kind: 'company', legalEntityId: company });
    const withOutlets = await give(MARTA, 'general-manager', {
      kind: 'unit',
      businessUnitId: hotel,
      withOutlets: true,
    });

    expect([atGroup.body.at, atCompany.body.at, withOutlets.body.at]).toEqual([
      TENANT,
      company,
      hotel,
    ]);
    expect(withOutlets.body.withOutlets).toBe(true);
  });

  it('answers with the grant already held when asked again', async () => {
    const first = await give(MARTA, 'front-office', atHotel());
    const again = await give(MARTA, 'front-office', atHotel());

    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect((await userOf(MARTA)).grants).toHaveLength(1);
  });

  it('refuses what cannot be: an unknown role, a place that is not there, the other reach', async () => {
    await give(MARTA, 'general-manager', atHotel());

    const cases: [Json | string, Json, number, string][] = [
      ['waiter', atHotel(), 400, 'unknown_role'],
      ['front-office', { kind: 'unit', businessUnitId: UNKNOWN_ID }, 404, 'place_not_found'],
      ['finance', { kind: 'company', legalEntityId: UNKNOWN_ID }, 404, 'place_not_found'],
      [
        'general-manager',
        { kind: 'unit', businessUnitId: hotel, withOutlets: true },
        409,
        'RoleAlreadyHeldWithOtherReach',
      ],
      [
        'unit-manager',
        { kind: 'unit', businessUnitId: lobbyBar, withOutlets: true },
        409,
        'OutletHasNoOutlets',
      ],
    ];
    for (const [roleId, at, status, error] of cases) {
      const res = await give(MARTA, String(roleId), at);
      expect([JSON.stringify(at), res.status, res.body.error]).toEqual([
        JSON.stringify(at),
        status,
        error,
      ]);
    }
  });

  it('refuses a malformed request', async () => {
    const bodies: [unknown, string][] = [
      [{}, 'invalid_body'],
      [{ roleId: 'finance' }, 'invalid_body'],
      [{ roleId: 'finance', at: { kind: 'region' } }, 'invalid_body'],
      [{ roleId: 'finance', at: { kind: 'group', withOutlets: true } }, 'invalid_body'],
      [{ roleId: 'finance', at: { kind: 'group' }, userId: IVO }, 'invalid_body'],
      [
        { roleId: 'finance', at: { kind: 'unit', businessUnitId: 'x' } },
        'invalid_business_unit_id',
      ],
      [
        { roleId: 'finance', at: { kind: 'company', legalEntityId: 'x' } },
        'invalid_legal_entity_id',
      ],
    ];
    for (const [body, error] of bodies) {
      const res = await send(OWNER, 'POST', `/v1/users/${MARTA}/grants`, body);
      expect([JSON.stringify(body), res.status, res.body.error]).toEqual([
        JSON.stringify(body),
        400,
        error,
      ]);
    }
    expect((await give('not-an-id', 'finance', { kind: 'group' })).body.error).toBe(
      'invalid_user_id',
    );
  });

  it('hands a role only to a user of this organisation', async () => {
    // May enter the tenant, has no profile; a user of another organisation; nobody at all.
    for (const userId of [STRANGER, OUTSIDER, UNKNOWN_ID]) {
      const res = await give(userId, 'finance', { kind: 'group' });
      expect([userId, res.status, res.body.error]).toEqual([userId, 404, 'user_not_found']);
    }
  });
});

describe('taking a role back', () => {
  it('stops the user at their next request, and keeps the grant as history', async () => {
    const grant = await give(MARTA, 'front-office', atHotel());
    expect((await frontDesk(MARTA)).status).toBe(200);

    const res = await takeBack(String(grant.body.id));

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(grant.body.id);
    expect(typeof res.body.revokedAt).toBe('string');
    expect(refusedFor(await frontDesk(MARTA))).toBe('reception.read');
    expect((await userOf(MARTA)).grants).toEqual([]);
    // Asked again: the same answer, nothing changed.
    const again = await takeBack(String(grant.body.id));
    expect([again.status, again.body.revokedAt]).toEqual([200, res.body.revokedAt]);
  });

  it('refuses the last grant that can hand out roles, and lets it go once there is another', async () => {
    const own = (await userOf(OWNER)).grants[0];
    if (own === undefined) throw new Error('the owner holds nothing');

    const last = await takeBack(own.id);
    expect([last.status, last.body.error]).toEqual([409, 'LastAccessManager']);

    await give(MARTA, 'owner', { kind: 'group' });
    // Marta is an owner now, and may take the first owner's role back.
    const res = await takeBack(own.id, MARTA);
    expect(res.status).toBe(200);
    expect(refusedFor(await send(OWNER, 'GET', '/v1/users'))).toBe('access.manage');
  });

  it('answers 404 for a grant that is not there or is another organisation’s', async () => {
    const theirs = (await users(OUTSIDER))[0]?.grants[0];
    if (theirs === undefined) throw new Error('the outsider holds nothing');

    for (const id of [UNKNOWN_ID, theirs.id]) {
      const res = await takeBack(id);
      expect([id, res.status, res.body.error]).toEqual([id, 404, 'grant_not_found']);
    }
    expect((await takeBack('nope')).body.error).toBe('invalid_access_grant_id');
    expect((await users(OUTSIDER))[0]?.grants).toHaveLength(1);
  });
});

describe('PATCH /v1/users/:userId', () => {
  it('names a user, trimming what was typed, and clears the name with null', async () => {
    const named = await rename(IVO, { name: '  Ivo Babić ' });
    expect([named.status, named.body.name]).toEqual([200, 'Ivo Babić']);

    const cleared = await rename(IVO, { name: null });
    expect([cleared.status, cleared.body.name]).toEqual([200, null]);
  });

  it('links a user to a staff member, and says so to that user', async () => {
    const linked = await rename(MARTA, { staffMemberId: ana });

    expect(linked.status).toBe(200);
    expect(linked.body.staffMember).toEqual({ id: ana, name: 'Ana' });
    expect((await send(MARTA, 'GET', '/v1/me')).body).toMatchObject({
      userId: MARTA,
      name: 'Marta Horvat',
      staffMember: { id: ana, name: 'Ana' },
    });

    const unlinked = await rename(MARTA, { staffMemberId: null });
    expect(unlinked.body.staffMember).toBeNull();
  });

  it('refuses a staff member who is already another user, or is not there', async () => {
    await rename(MARTA, { staffMemberId: ana });

    const taken = await rename(IVO, { staffMemberId: ana });
    const unknown = await rename(IVO, { staffMemberId: UNKNOWN_ID });
    const free = await rename(IVO, { staffMemberId: bruno });

    expect([taken.status, taken.body.error, taken.body.userId]).toEqual([
      409,
      'StaffMemberAlreadyLinked',
      MARTA,
    ]);
    expect([unknown.status, unknown.body.error]).toEqual([404, 'staff_member_not_found']);
    expect(free.status).toBe(200);
  });

  it('returns the user as they are for an empty change', async () => {
    const res = await rename(MARTA, {});

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      userId: MARTA,
      name: 'Marta Horvat',
      email: 'marta@example.com',
    });
  });

  it('refuses a malformed request, and a user who is not one', async () => {
    const bodies: [unknown, string][] = [
      [{ name: '   ' }, 'invalid_body'],
      [{ name: 'x'.repeat(121) }, 'invalid_body'],
      [{ name: 7 }, 'invalid_body'],
      [{ email: 'new@example.com' }, 'invalid_body'],
      [{ staffMemberId: 'x' }, 'invalid_staff_member_id'],
    ];
    for (const [body, error] of bodies) {
      const res = await rename(MARTA, body);
      expect([JSON.stringify(body), res.status, res.body.error]).toEqual([
        JSON.stringify(body),
        400,
        error,
      ]);
    }
    for (const userId of [STRANGER, OUTSIDER]) {
      const res = await rename(userId, { name: 'X' });
      expect([res.status, res.body.error]).toEqual([404, 'user_not_found']);
    }
  });
});

describe('a desk session without a PIN', () => {
  const mine = (as: string, unit = hotel) =>
    send(as, 'POST', `/v1/business-units/${unit}/staff-sessions/mine`, {});

  it('logs a linked user in as their staff member, with a token that works like one from a PIN', async () => {
    await give(MARTA, 'front-office', atHotel());
    await rename(MARTA, { staffMemberId: ana });

    const res = await mine(MARTA);

    expect(res.status).toBe(201);
    expect(res.body.staffMember).toMatchObject({ id: ana, name: 'Ana' });
    const token = String(res.body.token);
    const current = await app.inject({
      method: 'GET',
      url: `/v1/business-units/${hotel}/staff-sessions/current`,
      headers: { authorization: `Bearer ${String(tokens.get(MARTA))}`, 'x-staff-session': token },
    });
    expect([current.statusCode, (current.json() as Json).staffMember]).toMatchObject([
      200,
      { id: ana },
    ]);
  });

  it('refuses a user with no staff member, and a staff member not at that venue', async () => {
    await give(MARTA, 'front-office', { kind: 'group' });
    const unlinked = await mine(MARTA);
    await rename(MARTA, { staffMemberId: ana });
    const elsewhere = await mine(MARTA, lobbyBar);

    expect([unlinked.status, unlinked.body.error]).toEqual([409, 'not_linked_to_staff']);
    expect([elsewhere.status, elsewhere.body.error]).toEqual([404, 'staff_member_not_found']);
  });

  it('is not for a till device or a housekeeper, linked or not', async () => {
    await give(MARTA, 'till-device', atHotel());
    await give(IVO, 'housekeeping', atHotel());
    await rename(MARTA, { staffMemberId: ana });
    await rename(IVO, { staffMemberId: bruno });

    expect([refusedFor(await mine(MARTA)), refusedFor(await mine(IVO))]).toEqual([
      'staff.self',
      'staff.self',
    ]);
  });
});

describe('who may', () => {
  it('keeps users and their roles to an owner', async () => {
    await give(MARTA, 'general-manager', {
      kind: 'unit',
      businessUnitId: hotel,
      withOutlets: true,
    });
    const grant = (await userOf(MARTA)).grants[0];
    if (grant === undefined) throw new Error('fixture grant');

    // A manager runs the venue and hands out nothing, not even there.
    const attempts = [
      await send(MARTA, 'GET', '/v1/users'),
      await rename(IVO, { name: 'Renamed' }, MARTA),
      await give(IVO, 'front-office', atHotel(), MARTA),
      await takeBack(grant.id, MARTA),
    ];

    expect(attempts.map(refusedFor)).toEqual(Array(4).fill('access.manage'));
    expect((await userOf(IVO)).grants).toEqual([]);
  });

  it('gives names, and only names, to the roles whose screens say who did something', async () => {
    await give(MARTA, 'front-office', atHotel());
    await give(IVO, 'housekeeping', atHotel());

    const names = await send(MARTA, 'GET', '/v1/user-names');

    expect(names.status).toBe(200);
    const listed = names.body.users as Json[];
    expect(listed.map((entry) => Object.keys(entry).sort().join())).toEqual(
      Array(3).fill('name,userId'),
    );
    expect(listed.find((entry) => entry.userId === OWNER)?.name).toBe('Olga Owner');
    expect(listed.find((entry) => entry.userId === IVO)?.name).toBeNull();
    expect(refusedFor(await send(IVO, 'GET', '/v1/user-names'))).toBe('users.names');
  });

  it('tells a user their own name whatever they hold', async () => {
    const me = await send(IVO, 'GET', '/v1/me');
    const stranger = await send(STRANGER, 'GET', '/v1/me');

    expect(me.body).toMatchObject({ userId: IVO, name: null, staffMember: null, grants: [] });
    // No profile at all is no error: there is nothing to say.
    expect(stranger.body).toMatchObject({ userId: STRANGER, name: null, staffMember: null });
  });
});
