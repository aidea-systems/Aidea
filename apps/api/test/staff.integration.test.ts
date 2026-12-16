import { type Database, tenants, userTenantAccess } from '@bi/db';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

/**
 * Staff and PINs through HTTP. The app is built with this file's clock,
 * so a lockout is ended by moving `now`, not by waiting five minutes.
 */

const TENANT_A = '00000000-0000-0000-0000-00000000bb01';
const TENANT_B = '00000000-0000-0000-0000-00000000bb02';
const USER_A = '00000000-0000-0000-0000-0000000bb0a1';
const USER_B = '00000000-0000-0000-0000-0000000bb0a2';

const OIB_COMPANY = '18683136487';
const OIB_PERSON = '98765432106';
const MISSING_UUID = '00000000-0000-0000-0000-0000000000aa';
const START = new Date('2026-12-07T09:00:00.000Z');
const FIVE_MINUTES_MS = 5 * 60 * 1000;

let app: FastifyInstance;
let serviceDb: Database;
let superuserDb: Database;
let tokenA: string;
let tokenB: string;
let now: Date;

let cafe: string;
let restaurant: string;

type Json = Record<string, unknown>;

async function cleanupTestData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    for (const table of [
      'staff_sessions',
      'staff_business_units',
      'staff_members',
      'business_unit_modules',
      'business_units',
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
): Promise<{ status: number; body: Json; text: string }> {
  const res = await app.inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${token}`,
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  return { status: res.statusCode, body: res.json() as Json, text: res.body };
}

async function created(token: string, url: string, payload: Json): Promise<Json> {
  const res = await call('POST', token, url, payload);
  if (res.status !== 201) {
    throw new Error(`fixture POST ${url} answered ${res.status}: ${res.text}`);
  }
  return res.body;
}

/** Ana, who works at the cafe with PIN 4821, unless overridden. */
function staffBody(overrides: Json = {}): Json {
  return { name: 'Ana', pin: '4821', businessUnitIds: [cafe], ...overrides };
}

const verifyUrl = (staffId: unknown, unitId: string = cafe) =>
  `/v1/business-units/${unitId}/staff/${String(staffId)}/verify-pin`;

async function verify(staffId: unknown, pin: string, unitId: string = cafe) {
  return call('POST', tokenA, verifyUrl(staffId, unitId), { pin });
}

const SIXTEEN_HOURS_MS = 16 * 60 * 60 * 1000;

/** Log in at a till: `POST .../staff/:id/sessions` with the PIN. */
async function logIn(staffId: unknown, pin: string, unitId: string = cafe, token: string = tokenA) {
  return call('POST', token, `/v1/business-units/${unitId}/staff/${String(staffId)}/sessions`, {
    pin,
  });
}

/**
 * A request that carries a staff session token in `x-staff-session`,
 * beside the tablet's own sign-in. `sessionToken: null` sends no header.
 * The body is null for an answer without one (204).
 */
async function atTill(
  method: 'GET' | 'POST',
  url: string,
  sessionToken: string | null,
  token: string = tokenA,
): Promise<{ status: number; body: Json | null; text: string }> {
  const res = await app.inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${token}`,
      ...(sessionToken === null ? {} : { 'x-staff-session': sessionToken }),
      ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
    },
    ...(method === 'POST' ? { payload: {} } : {}),
  });
  return {
    status: res.statusCode,
    body: res.body === '' ? null : (res.json() as Json),
    text: res.body,
  };
}

const currentUrl = (unitId: string = cafe) => `/v1/business-units/${unitId}/staff-sessions/current`;
const endUrl = (unitId: string = cafe) => `/v1/business-units/${unitId}/staff-sessions/end`;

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
  ({ app, serviceDb, superuserDb } = await buildTestApp({ clock: () => now }));

  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'Staff API Test Tenant A' },
      { id: TENANT_B, name: 'Staff API Test Tenant B' },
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
  now = new Date(START.getTime());
  const le = await created(tokenA, '/v1/legal-entities', {
    name: 'Staff API Co',
    oib: OIB_COMPANY,
  });
  cafe = String(
    (
      await created(tokenA, '/v1/business-units', {
        legalEntityId: le.id,
        name: 'Caffe bar',
        industry: 'cafe',
      })
    ).id,
  );
  restaurant = String(
    (
      await created(tokenA, '/v1/business-units', {
        legalEntityId: le.id,
        name: 'Restoran',
        industry: 'restaurant',
      })
    ).id,
  );
});

describe('/v1/staff', () => {
  it('creates a staff member and never sends the PIN back', async () => {
    const res = await call(
      'POST',
      tokenA,
      '/v1/staff',
      staffBody({ name: '  Ana ', oib: OIB_PERSON, businessUnitIds: [cafe, restaurant] }),
    );
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      tenantId: TENANT_A,
      name: 'Ana',
      oib: OIB_PERSON,
      pinLockedUntil: null,
      isActive: true,
    });
    expect([...(res.body.businessUnitIds as string[])].sort()).toEqual([cafe, restaurant].sort());
    expect(Object.keys(res.body)).not.toContain('pin');
    expect(res.text).not.toContain('4821');
    expect(res.text).not.toContain('scrypt');

    const fetched = await call('GET', tokenA, `/v1/staff/${String(res.body.id)}`);
    expect(fetched.body).toEqual(res.body);
    expect(fetched.text).not.toContain('scrypt');
  });

  it('takes permissions from the closed list, none unless given, and replaces them whole', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());
    expect(ana.permissions).toEqual([]);

    const given = await call('PATCH', tokenA, `/v1/staff/${String(ana.id)}`, {
      permissions: ['cancel-receipts'],
    });
    expect([given.status, given.body.permissions]).toEqual([200, ['cancel-receipts']]);
    const cleared = await call('PATCH', tokenA, `/v1/staff/${String(ana.id)}`, { permissions: [] });
    expect(cleared.body.permissions).toEqual([]);

    const unknown = await call('PATCH', tokenA, `/v1/staff/${String(ana.id)}`, {
      permissions: ['sell-at-cost'],
    });
    expect([unknown.status, unknown.body.error]).toEqual([400, 'invalid_body']);
    const atCreation = await created(
      tokenA,
      '/v1/staff',
      staffBody({ name: 'Iva', permissions: ['take-back-cash', 'cancel-receipts'] }),
    );
    expect([...(atCreation.permissions as string[])].sort()).toEqual([
      'cancel-receipts',
      'take-back-cash',
    ]);
  });

  it('gives each venue its pick list', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());
    const marko = await created(
      tokenA,
      '/v1/staff',
      staffBody({ name: 'Marko', pin: '1111', businessUnitIds: [cafe, restaurant] }),
    );
    const gone = await created(tokenA, '/v1/staff', staffBody({ name: 'Zoran', pin: '2222' }));
    await call('POST', tokenA, `/v1/staff/${String(gone.id)}/deactivate`, { reason: 'left' });

    const ids = async (query: string): Promise<unknown[]> => {
      const res = await call('GET', tokenA, `/v1/staff${query}`);
      expect(res.status).toBe(200);
      expect(res.text).not.toContain('scrypt');
      return (res.body.staff as Json[]).map((s) => s.id);
    };
    expect(await ids(`?businessUnitId=${cafe}`)).toEqual([ana.id, marko.id]);
    expect(await ids(`?businessUnitId=${restaurant}`)).toEqual([marko.id]);
    expect(await ids('?includeInactive=true')).toEqual([ana.id, marko.id, gone.id]);

    const bad = await call('GET', tokenA, '/v1/staff?businessUnitId=nope');
    expect([bad.status, bad.body.error]).toEqual([400, 'invalid_business_unit_id']);
  });

  it('refuses malformed, unknown and conflicting input with distinct answers', async () => {
    await created(tokenA, '/v1/staff', staffBody({ oib: OIB_PERSON }));
    await call('POST', tokenA, `/v1/business-units/${restaurant}/deactivate`, {});

    await expectAnswers('POST', '/v1/staff', [
      [{ name: 'Iva' }, 400, 'invalid_body'], // every staff member has a PIN
      [staffBody({ name: 'Iva', pin: 4821 }), 400, 'invalid_body'], // a string of digits
      [staffBody({ name: 'Iva', pinHash: 'x' }), 400, 'invalid_body'],
      [staffBody({ name: 'Iva', pin: '12' }), 400, 'invalid_pin'],
      [staffBody({ name: 'Iva', pin: '12ab' }), 400, 'invalid_pin'],
      [staffBody({ name: 'Iva', pin: '123456789' }), 400, 'invalid_pin'],
      [staffBody({ name: 'Iva', oib: '12345678901' }), 400, 'invalid_oib'],
      [
        staffBody({ name: 'Iva', businessUnitIds: [cafe, 'nope'] }),
        400,
        'invalid_business_unit_id',
      ],
      [staffBody({ name: 'Iva', businessUnitIds: [MISSING_UUID] }), 404, 'business_unit_not_found'],
      [staffBody({ name: 'Iva', businessUnitIds: [restaurant] }), 409, 'BusinessUnitInactive'],
      [staffBody({ name: 'ANA' }), 409, 'StaffNameAlreadyExists'],
      [staffBody({ name: 'Iva', oib: OIB_PERSON }), 409, 'StaffOibAlreadyExists'],
    ]);

    // A PIN mistake is described, never repeated.
    const res = await call('POST', tokenA, '/v1/staff', staffBody({ name: 'Iva', pin: '98x7' }));
    expect(res.body).toEqual({ error: 'invalid_pin', reason: 'not_digits' });
    expect(res.text).not.toContain('98x7');
  });

  it('edits a staff member, but not their PIN, through PATCH', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody({ oib: OIB_PERSON }));
    const url = `/v1/staff/${String(ana.id)}`;

    const res = await call('PATCH', tokenA, url, {
      name: 'Ana K.',
      oib: null,
      businessUnitIds: [restaurant],
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Ana K.', oib: null, businessUnitIds: [restaurant] });

    await expectAnswers('PATCH', url, [
      [{ pin: '0000' }, 400, 'invalid_body'],
      [{ oib: 'nope' }, 400, 'invalid_oib'],
      [{ businessUnitIds: [MISSING_UUID] }, 404, 'business_unit_not_found'],
    ]);
    await expectAnswers('PATCH', `/v1/staff/${MISSING_UUID}`, [
      [{ name: 'x' }, 404, 'staff_member_not_found'],
    ]);

    await call('POST', tokenA, `${url}/deactivate`, {});
    await expectAnswers('PATCH', url, [[{ name: 'x' }, 409, 'CannotUpdateInactiveStaffMember']]);
    expect((await call('DELETE', tokenA, url)).status).toBe(404);
  });
});

describe('checking a PIN', () => {
  it('answers 200 with the staff member for the right PIN', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());
    const res = await verify(ana.id, '4821');
    expect(res.status).toBe(200);
    expect(res.body.staffMember).toMatchObject({ id: ana.id, name: 'Ana' });
    expect(res.text).not.toContain('4821');
  });

  it('counts wrong PINs down with 403, then locks with 423, and never answers 401', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());

    for (const attemptsLeft of [4, 3, 2, 1]) {
      const res = await verify(ana.id, '0000');
      expect([res.status, res.body]).toEqual([403, { error: 'wrong_pin', attemptsLeft }]);
    }
    const lockedUntil = new Date(START.getTime() + FIVE_MINUTES_MS).toISOString();
    const fifth = await verify(ana.id, '0000');
    expect([fifth.status, fifth.body]).toEqual([423, { error: 'staff_pin_locked', lockedUntil }]);

    // Locked: the right PIN is not accepted either.
    now = new Date(START.getTime() + 60_000);
    const right = await verify(ana.id, '4821');
    expect([right.status, right.body.error]).toEqual([423, 'staff_pin_locked']);
    expect((await call('GET', tokenA, `/v1/staff/${String(ana.id)}`)).body.pinLockedUntil).toBe(
      lockedUntil,
    );

    // Five minutes after the fifth wrong PIN it is over.
    now = new Date(START.getTime() + FIVE_MINUTES_MS);
    expect((await verify(ana.id, '4821')).status).toBe(200);
  });

  it("does not count a PIN that could not be anyone's", async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());
    for (const pin of ['12', 'abcd', '']) {
      const res = await verify(ana.id, pin);
      expect([res.status, res.body.error]).toEqual([400, 'invalid_pin']);
    }
    const res = await verify(ana.id, '0000');
    expect(res.body).toEqual({ error: 'wrong_pin', attemptsLeft: 4 });
  });

  it('answers 404 for anyone who cannot identify themselves at that venue', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody({ businessUnitIds: [cafe] }));

    const cases = [
      await verify(MISSING_UUID, '4821'),
      await verify(ana.id, '4821', restaurant), // not assigned there
      await verify(ana.id, '4821', MISSING_UUID),
      await call('POST', tokenB, verifyUrl(ana.id), { pin: '4821' }), // another tenant
    ];
    expect(cases.map((c) => [c.status, c.body])).toEqual(
      Array.from({ length: 4 }, () => [404, { error: 'staff_member_not_found' }]),
    );

    await call('POST', tokenA, `/v1/staff/${String(ana.id)}/deactivate`, {});
    expect((await verify(ana.id, '4821')).status).toBe(404);

    const malformed = await call('POST', tokenA, verifyUrl('nope'), { pin: '4821' });
    expect([malformed.status, malformed.body.error]).toEqual([400, 'invalid_staff_member_id']);
  });

  it('keeps 401 for a missing or invalid session, not for a PIN', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());
    const anonymous = await app.inject({
      method: 'POST',
      url: verifyUrl(ana.id),
      payload: { pin: '4821' },
    });
    expect(anonymous.statusCode).toBe(401);
  });
});

describe('staff sessions: log in once, stay logged in until log-out', () => {
  it('logs in with the PIN and answers 201 with a token, and never with the PIN', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody({ oib: OIB_PERSON }));

    const res = await logIn(ana.id, '4821');

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      expiresAt: new Date(START.getTime() + SIXTEEN_HOURS_MS).toISOString(),
      staffMember: { id: ana.id, name: 'Ana' },
    });
    expect(Object.keys(res.body).sort()).toEqual(['expiresAt', 'staffMember', 'token']);
    expect(res.text).not.toContain('4821');
  });

  it('says who is logged in for the token, and nobody without a good one', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());
    const token = String((await logIn(ana.id, '4821')).body.token);

    const current = await atTill('GET', currentUrl(), token);
    expect(current.status).toBe(200);
    expect(current.body).toMatchObject({
      expiresAt: new Date(START.getTime() + SIXTEEN_HOURS_MS).toISOString(),
      staffMember: { id: ana.id, name: 'Ana' },
    });
    // The token is not echoed back.
    expect(current.text).not.toContain(token);

    for (const bad of [null, 'A'.repeat(43), '', 'x'.repeat(500)]) {
      const res = await atTill('GET', currentUrl(), bad);
      // 403, never 401: the tablet's own sign-in is fine and must not be dropped.
      expect([res.status, res.body]).toEqual([403, { error: 'staff_session_not_valid' }]);
    }
    // Her cafe session is not one at the restaurant.
    const elsewhere = await atTill('GET', currentUrl(restaurant), token);
    expect(elsewhere.status).toBe(403);
  });

  it('refuses a wrong PIN like the PIN check does, and starts no session', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());

    const wrong = await logIn(ana.id, '0000');
    expect([wrong.status, wrong.body]).toEqual([403, { error: 'wrong_pin', attemptsLeft: 4 }]);
    // The wrong try at log-in counts for the PIN check too: it is one counter.
    const next = await verify(ana.id, '0000');
    expect(next.body).toEqual({ error: 'wrong_pin', attemptsLeft: 3 });

    const malformed = await logIn(ana.id, '12');
    expect([malformed.status, malformed.body.error]).toEqual([400, 'invalid_pin']);
    const notHere = await logIn(ana.id, '4821', restaurant);
    expect([notHere.status, notHere.body.error]).toEqual([404, 'staff_member_not_found']);
    const nobody = await logIn(MISSING_UUID, '4821');
    expect([nobody.status, nobody.body.error]).toEqual([404, 'staff_member_not_found']);
  });

  it('locks out after five wrong PINs with 423', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());
    for (let i = 0; i < 4; i++) await logIn(ana.id, '0000');

    const fifth = await logIn(ana.id, '0000');
    expect([fifth.status, fifth.body.error]).toEqual([423, 'staff_pin_locked']);
    const right = await logIn(ana.id, '4821');
    expect([right.status, right.body.error]).toEqual([423, 'staff_pin_locked']);
  });

  it('logs out with 204, after which the token is worthless', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());
    const token = String((await logIn(ana.id, '4821')).body.token);

    const out = await atTill('POST', endUrl(), token);
    expect([out.status, out.body]).toEqual([204, null]);
    expect((await atTill('GET', currentUrl(), token)).status).toBe(403);

    // Always 204: a second time, a made-up token, no token. Nothing can be learned from it.
    for (const any of [token, 'A'.repeat(43), null]) {
      expect((await atTill('POST', endUrl(), any)).status).toBe(204);
    }
  });

  it('expires after sixteen hours when nobody logs out', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());
    const token = String((await logIn(ana.id, '4821')).body.token);

    now = new Date(START.getTime() + SIXTEEN_HOURS_MS - 1000);
    expect((await atTill('GET', currentUrl(), token)).status).toBe(200);
    now = new Date(START.getTime() + SIXTEEN_HOURS_MS);
    expect((await atTill('GET', currentUrl(), token)).status).toBe(403);
  });

  it('ends when the PIN is changed, and when the person is deactivated', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());
    const first = String((await logIn(ana.id, '4821')).body.token);

    await call('POST', tokenA, `/v1/staff/${String(ana.id)}/pin`, { pin: '9999' });
    expect((await atTill('GET', currentUrl(), first)).status).toBe(403);

    const second = String((await logIn(ana.id, '9999')).body.token);
    expect((await atTill('GET', currentUrl(), second)).status).toBe(200);
    await call('POST', tokenA, `/v1/staff/${String(ana.id)}/deactivate`, {});
    expect((await atTill('GET', currentUrl(), second)).status).toBe(403);
  });

  it('is of no use to another tenant, and needs the tablet to be signed in', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());
    const token = String((await logIn(ana.id, '4821')).body.token);

    // Tenant B with tenant A's venue id and session token.
    const asOther = await atTill('GET', currentUrl(), token, tokenB);
    expect(asOther.status).toBe(403);
    await atTill('POST', endUrl(), token, tokenB);
    expect((await atTill('GET', currentUrl(), token)).status).toBe(200);

    // A staff session is not a sign-in: without the tablet's own token it is 401.
    const res = await app.inject({
      method: 'GET',
      url: currentUrl(),
      headers: { 'x-staff-session': token },
    });
    expect(res.statusCode).toBe(401);
  });

  it('answers 400 for a venue id that is not a UUID', async () => {
    const res = await atTill('GET', '/v1/business-units/not-a-uuid/staff-sessions/current', null);
    expect([res.status, res.body?.error]).toEqual([400, 'invalid_business_unit_id']);
  });
});

describe('POST /v1/staff/:id/pin', () => {
  it('sets a new PIN, which also ends a lockout', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());
    for (let i = 0; i < 5; i += 1) await verify(ana.id, '0000');
    expect((await verify(ana.id, '4821')).status).toBe(423);

    const res = await call('POST', tokenA, `/v1/staff/${String(ana.id)}/pin`, { pin: '9090' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: ana.id, pinLockedUntil: null });
    expect(res.text).not.toContain('9090');

    expect((await verify(ana.id, '4821')).status).toBe(403);
    expect((await verify(ana.id, '9090')).status).toBe(200);
  });

  it('refuses a malformed PIN and an unknown staff member', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());
    await expectAnswers('POST', `/v1/staff/${String(ana.id)}/pin`, [
      [{}, 400, 'invalid_body'],
      [{ pin: '4821', oldPin: '0000' }, 400, 'invalid_body'],
      [{ pin: '1' }, 400, 'invalid_pin'],
    ]);
    await expectAnswers('POST', `/v1/staff/${MISSING_UUID}/pin`, [
      [{ pin: '9090' }, 404, 'staff_member_not_found'],
    ]);
  });
});

describe('a venue’s staff, for its Employees screen', () => {
  const venueStaff = (unitId: string, query = '', token = tokenA) =>
    call('GET', token, `/v1/business-units/${unitId}/staff${query}`);

  it('lists who works at the venue, without the OIB, and the deactivated only when asked', async () => {
    const ana = await created(
      tokenA,
      '/v1/staff',
      staffBody({ oib: OIB_PERSON, permissions: ['cancel-receipts'] }),
    );
    const bruno = await created(
      tokenA,
      '/v1/staff',
      staffBody({ name: 'Bruno', businessUnitIds: [cafe, restaurant] }),
    );
    await created(tokenA, '/v1/staff', staffBody({ name: 'Cvita', businessUnitIds: [restaurant] }));
    const dora = await created(tokenA, '/v1/staff', staffBody({ name: 'Dora' }));
    await call('POST', tokenA, `/v1/staff/${String(dora.id)}/deactivate`, {});

    const listed = await venueStaff(cafe);
    expect(listed.status).toBe(200);
    expect(listed.body.staff).toEqual([
      {
        id: ana.id,
        name: 'Ana',
        hasOib: true,
        businessUnitIds: [cafe],
        permissions: ['cancel-receipts'],
        isActive: true,
      },
      {
        id: bruno.id,
        name: 'Bruno',
        hasOib: false,
        businessUnitIds: expect.arrayContaining([cafe, restaurant]),
        permissions: [],
        isActive: true,
      },
    ]);
    // The OIB itself is never in it.
    expect(listed.text).not.toContain(OIB_PERSON);

    const all = await venueStaff(cafe, '?includeInactive=true');
    expect((all.body.staff as Json[]).map((m) => [m.name, m.isActive])).toEqual([
      ['Ana', true],
      ['Bruno', true],
      ['Dora', false],
    ]);
  });

  it('refuses a malformed request, and does not know another tenant’s venue', async () => {
    expect((await venueStaff(cafe, '?includeInactive=maybe')).body.error).toBe('invalid_query');
    expect((await venueStaff(cafe, '?limit=5')).body.error).toBe('invalid_query');
    const theirs = await venueStaff(cafe, '', tokenB);
    expect(theirs.status === 404 || theirs.status === 403).toBe(true);
  });
});

describe('/v1/staff: tenant isolation', () => {
  it('shows another tenant nobody and lets it change nobody', async () => {
    const ana = await created(tokenA, '/v1/staff', staffBody());
    const url = `/v1/staff/${String(ana.id)}`;

    const answers = [
      await call('GET', tokenB, url),
      await call('PATCH', tokenB, url, { name: 'x' }),
      await call('POST', tokenB, `${url}/pin`, { pin: '0000' }),
      await call('POST', tokenB, `${url}/deactivate`, {}),
    ];
    expect(answers.map((a) => [a.status, a.body.error])).toEqual(
      Array.from({ length: 4 }, () => [404, 'staff_member_not_found']),
    );
    expect((await call('GET', tokenB, '/v1/staff?includeInactive=true')).body.staff).toEqual([]);

    // Tenant B cannot assign its own staff to tenant A's venue.
    const cross = await call('POST', tokenB, '/v1/staff', staffBody());
    expect([cross.status, cross.body.error]).toEqual([404, 'business_unit_not_found']);

    // The PIN tenant B tried to set did not take.
    expect((await verify(ana.id, '4821')).status).toBe(200);
  });
});
