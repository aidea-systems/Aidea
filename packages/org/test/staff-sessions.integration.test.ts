import {
  type BusinessUnitId,
  type LegalEntityId,
  type StaffMemberId,
  isErr,
  isOk,
  parseOib,
  runWithTenantContext,
  unsafeBusinessUnitId,
  unsafeStaffMemberId,
} from '@bi/core';
import { type Database, withExplicitTenant, withTenantTx } from '@bi/db';
import { createLegalEntity, legalEntityLookup } from '@bi/financial';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_FAILED_PIN_ATTEMPTS,
  type Pin,
  STAFF_SESSION_MAX_AGE_MS,
  STAFF_SESSION_TOKEN_MAX_LENGTH,
  type StaffMember,
  createBusinessUnit,
  createStaffMember,
  deactivateBusinessUnit,
  deactivateStaffMember,
  endStaffSession,
  ensureUserProfile,
  parsePin,
  reactivateStaffMember,
  resolveStaffSession,
  setStaffPin,
  staffSessionLookup,
  startOwnStaffSession,
  startStaffSession,
  updateStaffMember,
  updateUserProfile,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import { fixturePresets, fixtureRegistry } from './helpers/fixture-modules.js';
import {
  ORG_TENANT_A,
  ORG_TENANT_B,
  ORG_USER_A,
  ORG_USER_B,
  cleanupOrgTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

/**
 * Staff sessions against the real database: logging in at a till with a
 * PIN, staying logged in, and every way a session stops being valid.
 * See "StaffSession" in docs/modules/org.md. The clock is a variable of
 * this file, so expiry is tested by moving it.
 */

const OIB_COMPANY = '18683136487';
const OIB_PERSON = '98765432106';
const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';
const START = new Date('2026-12-07T09:00:00.000Z');

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;

let now: Date;
const deps = { clock: () => now };

/** One company with two venues, and Ana who works at the cafe with PIN 4821. */
let cafe: BusinessUnitId;
let restaurant: BusinessUnitId;
let ana: StaffMember;

type As = <T>(fn: () => Promise<T>) => Promise<T>;
const asA: As = (fn) =>
  runWithTenantContext({ tenantId: ORG_TENANT_A, userId: ORG_USER_A, roles: [] }, fn);
const asB: As = (fn) =>
  runWithTenantContext({ tenantId: ORG_TENANT_B, userId: ORG_USER_B, roles: [] }, fn);

function pin(value: string): Pin {
  const r = parsePin(value);
  if (!isOk(r)) throw new Error('fixture PIN is invalid');
  return r.value;
}

async function unit(as: As, legalEntityId: LegalEntityId, name: string): Promise<BusinessUnitId> {
  const r = await as(() =>
    createBusinessUnit(
      userDb,
      { legalEntities: legalEntityLookup, modules: fixtureRegistry, presets: fixturePresets },
      { legalEntityId, name, industry: 'cafe' },
    ),
  );
  if (!isOk(r)) throw new Error(`fixture business unit: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

const start = (
  staffMemberId: StaffMemberId,
  pinValue: string,
  businessUnitId: BusinessUnitId = cafe,
  as: As = asA,
) =>
  as(() => startStaffSession(userDb, deps, { businessUnitId, staffMemberId, pin: pin(pinValue) }));

/** Log Ana in at the cafe and return her token. */
async function logIn(businessUnitId: BusinessUnitId = cafe): Promise<string> {
  const r = await start(ana.id, '4821', businessUnitId);
  if (!isOk(r)) throw new Error(`fixture session: ${JSON.stringify(r.error)}`);
  return r.value.token;
}

/** Whose valid session is this, at this venue, now? The staff member's name, or null. */
async function holder(
  token: string,
  businessUnitId: BusinessUnitId = cafe,
  as: As = asA,
): Promise<string | null> {
  const resolved = await as(() =>
    withTenantTx(userDb, (tx) => resolveStaffSession(tx, { businessUnitId, token, now })),
  );
  return resolved === null ? null : resolved.staffMember.name;
}

const logOut = (token: string, businessUnitId: BusinessUnitId = cafe, as: As = asA) =>
  as(() => endStaffSession(userDb, { businessUnitId, token }));

async function sessionRows(): Promise<Record<string, unknown>[]> {
  const rows = await superuserDb.execute(
    sql`select * from app.staff_sessions where tenant_id = ${ORG_TENANT_A} order by created_at`,
  );
  return rows as unknown as Record<string, unknown>[];
}

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
});

afterAll(async () => {
  await cleanupOrgTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupOrgTestData(superuserDb);
  now = new Date(START.getTime());

  const companyOib = parseOib(OIB_COMPANY);
  if (!isOk(companyOib)) throw new Error('bad fixture OIB');
  const company = await asA(() =>
    createLegalEntity(userDb, { name: 'Ugostiteljstvo d.o.o.', oib: companyOib.value }),
  );
  if (!isOk(company)) throw new Error('fixture legal entity');
  cafe = await unit(asA, company.value.id, 'Caffe bar Centar');
  restaurant = await unit(asA, company.value.id, 'Restoran');

  const personOib = parseOib(OIB_PERSON);
  if (!isOk(personOib)) throw new Error('bad fixture OIB');
  const created = await asA(() =>
    createStaffMember(userDb, {
      name: 'Ana',
      pin: pin('4821'),
      oib: personOib.value,
      businessUnitIds: [cafe],
    }),
  );
  if (!isOk(created)) throw new Error(`fixture staff: ${JSON.stringify(created.error)}`);
  ana = created.value;
});

describe('startStaffSession', () => {
  it('starts a session for a correct PIN and returns its token once', async () => {
    const r = await start(ana.id, '4821');

    if (!isOk(r)) throw new Error(`unexpected err: ${JSON.stringify(r.error)}`);
    expect(r.value.staffMember).toMatchObject({ id: ana.id, name: 'Ana' });
    expect(r.value.session).toMatchObject({
      staffMemberId: ana.id,
      businessUnitId: cafe,
      tenantId: ORG_TENANT_A,
      startedAt: START,
      expiresAt: new Date(START.getTime() + STAFF_SESSION_MAX_AGE_MS),
      endedAt: null,
      endedReason: null,
    });
    // 32 random bytes as URL-safe text.
    expect(r.value.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await holder(r.value.token)).toBe('Ana');
  });

  it('stores the hash of the token and never the token', async () => {
    const token = await logIn();

    const rows = await sessionRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain(token);
    // Nothing the package hands out carries the token or its hash either.
    const again = await start(ana.id, '4821');
    if (!isOk(again)) throw new Error('unexpected err');
    expect(JSON.stringify(again.value.session)).not.toContain(again.value.token);
    expect(Object.keys(again.value.session)).not.toContain('tokenHash');
  });

  it('gives every session its own token, and starting one does not end another', async () => {
    const first = await logIn();
    const second = await logIn();

    expect(second).not.toBe(first);
    expect(await holder(first)).toBe('Ana');
    expect(await holder(second)).toBe('Ana');
  });

  it('answers a wrong PIN exactly like the PIN check, counts it, and starts nothing', async () => {
    const wrong = await start(ana.id, '0000');
    expect(isErr(wrong) && wrong.error).toEqual({
      kind: 'WrongPin',
      attemptsLeft: MAX_FAILED_PIN_ATTEMPTS - 1,
    });

    // The failed attempt was committed although the call returned an error:
    // the next wrong one has one try fewer.
    const wrongAgain = await start(ana.id, '0000');
    expect(isErr(wrongAgain) && wrongAgain.error).toEqual({
      kind: 'WrongPin',
      attemptsLeft: MAX_FAILED_PIN_ATTEMPTS - 2,
    });
    expect(await sessionRows()).toEqual([]);
  });

  it('locks after too many wrong PINs, and the right PIN then starts nothing either', async () => {
    for (let i = 0; i < MAX_FAILED_PIN_ATTEMPTS; i++) await start(ana.id, '0000');

    const locked = await start(ana.id, '4821');
    expect(isErr(locked) && locked.error.kind).toBe('StaffPinLocked');
    expect(await sessionRows()).toEqual([]);
  });

  it('reports everyone who cannot identify themselves at that venue as not found', async () => {
    const elsewhere = await start(ana.id, '4821', restaurant);
    const nobody = await start(unsafeStaffMemberId(UNKNOWN_ID), '4821');
    const nowhere = await start(ana.id, '4821', unsafeBusinessUnitId(UNKNOWN_ID));
    const otherTenant = await start(ana.id, '4821', cafe, asB);

    for (const r of [elsewhere, nobody, nowhere, otherTenant]) {
      expect(isErr(r) && r.error.kind).toBe('StaffMemberNotFound');
    }
    expect(await sessionRows()).toEqual([]);
  });
});

describe('startOwnStaffSession', () => {
  // A signed-in user, as the sign-in service knows them; linked to Ana in most tests.
  const ANA_USER = '00000000-0000-0000-0000-00000000c1f1';
  const link = async (staffMemberId: StaffMemberId | null) => {
    await asA(() => ensureUserProfile(userDb, { userId: ANA_USER }));
    const r = await asA(() => updateUserProfile(userDb, ANA_USER, { staffMemberId }));
    if (!isOk(r)) throw new Error(`fixture link: ${JSON.stringify(r.error)}`);
  };
  const own = (businessUnitId: BusinessUnitId = cafe) =>
    asA(() => startOwnStaffSession(userDb, deps, { businessUnitId, userId: ANA_USER }));

  it('starts an ordinary session for the staff member the user is, with no PIN', async () => {
    await link(ana.id);

    const r = await own();

    if (!isOk(r)) throw new Error(`unexpected err: ${JSON.stringify(r.error)}`);
    expect(r.value.staffMember).toMatchObject({ id: ana.id, name: 'Ana' });
    expect(r.value.session).toMatchObject({ staffMemberId: ana.id, businessUnitId: cafe });
    expect(await holder(r.value.token)).toBe('Ana');
    // It ends like any other.
    now = new Date(START.getTime() + STAFF_SESSION_MAX_AGE_MS);
    expect(await holder(r.value.token)).toBeNull();
  });

  it('is not stopped by a PIN lockout, and counts no try', async () => {
    await link(ana.id);
    for (let i = 0; i < MAX_FAILED_PIN_ATTEMPTS; i += 1) await start(ana.id, '0000');
    expect(isErr(await start(ana.id, '4821'))).toBe(true);

    const r = await own();

    expect(isOk(r)).toBe(true);
    // The lockout itself is untouched: the PIN is still refused until it runs out.
    expect(isErr(await start(ana.id, '4821'))).toBe(true);
  });

  it('refuses a user linked to nobody', async () => {
    await link(null);

    expect(await own()).toEqual({
      kind: 'err',
      error: { kind: 'NotLinkedToStaff', userId: ANA_USER },
    });
    // Nor one without a profile at all.
    const stranger = await asA(() =>
      startOwnStaffSession(userDb, deps, {
        businessUnitId: cafe,
        userId: '00000000-0000-0000-0000-00000000c1f9',
      }),
    );
    expect(isErr(stranger) && stranger.error.kind).toBe('NotLinkedToStaff');
  });

  it('refuses where the staff member cannot work: another venue, deactivated, a closed venue', async () => {
    await link(ana.id);
    const notFound = { kind: 'StaffMemberNotFound', staffMemberId: ana.id };

    expect(isErr(await own(restaurant)) && (await own(restaurant))).toMatchObject({
      error: { ...notFound, businessUnitId: restaurant },
    });
    await asA(() => deactivateStaffMember(userDb, ana.id));
    expect((await own()).kind === 'err' && (await own())).toMatchObject({ error: notFound });
    await asA(() => reactivateStaffMember(userDb, ana.id));
    expect(isOk(await own())).toBe(true);
    await asA(() => deactivateBusinessUnit(userDb, cafe));
    expect(isErr(await own())).toBe(true);
    expect(await sessionRows()).toHaveLength(1);
  });
});

describe('resolveStaffSession', () => {
  it('is valid until the moment it expires, and not from then on', async () => {
    const token = await logIn();

    now = new Date(START.getTime() + STAFF_SESSION_MAX_AGE_MS - 1);
    expect(await holder(token)).toBe('Ana');

    now = new Date(START.getTime() + STAFF_SESSION_MAX_AGE_MS);
    expect(await holder(token)).toBeNull();
  });

  it('is valid only at the venue it was started at', async () => {
    const token = await logIn();
    // Ana now also works at the restaurant; her cafe session is still not one there.
    await asA(() => updateStaffMember(userDb, ana.id, { businessUnitIds: [cafe, restaurant] }));

    expect(await holder(token, cafe)).toBe('Ana');
    expect(await holder(token, restaurant)).toBeNull();
  });

  it('stops at once when the person is deactivated, and works again when they are back', async () => {
    const token = await logIn();

    await asA(() => deactivateStaffMember(userDb, ana.id));
    expect(await holder(token)).toBeNull();

    // Nothing ended the session itself: its validity is judged each time.
    await asA(() => reactivateStaffMember(userDb, ana.id));
    expect(await holder(token)).toBe('Ana');
  });

  it('stops at once when the person is taken off the venue', async () => {
    const token = await logIn();

    await asA(() => updateStaffMember(userDb, ana.id, { businessUnitIds: [restaurant] }));

    expect(await holder(token)).toBeNull();
  });

  it('stops when the venue is closed', async () => {
    const token = await logIn();

    await asA(() => deactivateBusinessUnit(userDb, cafe));

    expect(await holder(token)).toBeNull();
  });

  it.each([
    ['a token nobody was given', 'A'.repeat(43)],
    ['the empty string', ''],
    ['something far too long', 'x'.repeat(STAFF_SESSION_TOKEN_MAX_LENGTH + 1)],
  ])('answers null for %s', async (_label, token) => {
    await logIn();
    expect(await holder(token)).toBeNull();
  });

  it('cannot be reached from another tenant, even with the right token and venue id', async () => {
    const token = await logIn();

    expect(await holder(token, cafe, asB)).toBeNull();
    // And another tenant cannot end it.
    await logOut(token, cafe, asB);
    expect(await holder(token)).toBe('Ana');
  });
});

describe('endStaffSession', () => {
  it('ends the session; the token is worthless afterwards', async () => {
    const token = await logIn();

    await logOut(token);

    expect(await holder(token)).toBeNull();
    const rows = await sessionRows();
    expect(rows[0]).toMatchObject({ ended_reason: 'logout' });
    expect(rows[0]?.ended_at).not.toBeNull();
  });

  it('ends only the session it names', async () => {
    const onTabletOne = await logIn();
    const onTabletTwo = await logIn();

    await logOut(onTabletOne);

    expect(await holder(onTabletOne)).toBeNull();
    expect(await holder(onTabletTwo)).toBe('Ana');
  });

  it('is silent about a token that names no open session here', async () => {
    const token = await logIn();

    // None of these throws or says anything, and none ends Ana's session.
    await logOut('A'.repeat(43));
    await logOut('');
    await logOut(token, restaurant);
    expect(await holder(token)).toBe('Ana');

    // Logging out twice is the same as once.
    await logOut(token);
    const endedAt = (await sessionRows())[0]?.ended_at;
    await logOut(token);
    expect((await sessionRows())[0]?.ended_at).toEqual(endedAt);
  });
});

describe('setStaffPin', () => {
  it('ends every open session of that person, at every venue, and of nobody else', async () => {
    await asA(() => updateStaffMember(userDb, ana.id, { businessUnitIds: [cafe, restaurant] }));
    const atCafe = await logIn(cafe);
    const atRestaurant = await logIn(restaurant);
    const marko = await asA(() =>
      createStaffMember(userDb, { name: 'Marko', pin: pin('1357'), businessUnitIds: [cafe] }),
    );
    if (!isOk(marko)) throw new Error('fixture staff');
    const markos = await start(marko.value.id, '1357');
    if (!isOk(markos)) throw new Error('fixture session');

    const changed = await asA(() => setStaffPin(userDb, ana.id, pin('9999')));

    expect(isOk(changed)).toBe(true);
    expect(await holder(atCafe, cafe)).toBeNull();
    expect(await holder(atRestaurant, restaurant)).toBeNull();
    expect(await holder(markos.value.token)).toBe('Marko');
    const reasons = (await sessionRows()).map((row) => row.ended_reason);
    expect(reasons).toEqual(['pin_changed', 'pin_changed', null]);

    // With the new PIN she logs in again.
    const again = await start(ana.id, '9999');
    expect(isOk(again)).toBe(true);
  });
});

describe('staffSessionLookup (the interface other modules call)', () => {
  it('returns who the session belongs to, with what a receipt needs', async () => {
    const token = await logIn();

    const found = await withExplicitTenant(userDb, ORG_TENANT_A, ORG_USER_A, (tx) =>
      staffSessionLookup.resolveStaffSession(tx, { businessUnitId: cafe, token, now }),
    );

    expect(found).toEqual({
      sessionId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      staffMemberId: ana.id,
      name: 'Ana',
      oib: OIB_PERSON,
      // Created without any: a new staff member holds no permission.
      permissions: [],
    });
  });

  it('carries the permissions the person holds now, not when they logged in', async () => {
    const token = await logIn();
    const permissionsNow = async () =>
      (
        await withExplicitTenant(userDb, ORG_TENANT_A, ORG_USER_A, (tx) =>
          staffSessionLookup.resolveStaffSession(tx, { businessUnitId: cafe, token, now }),
        )
      )?.permissions;

    await asA(() => updateStaffMember(userDb, ana.id, { permissions: ['cancel-receipts'] }));
    expect(await permissionsNow()).toEqual(['cancel-receipts']);
    await asA(() => updateStaffMember(userDb, ana.id, { permissions: [] }));
    expect(await permissionsNow()).toEqual([]);
  });

  it('returns null for a session that is not valid', async () => {
    const token = await logIn();
    await logOut(token);

    const found = await withExplicitTenant(userDb, ORG_TENANT_A, ORG_USER_A, (tx) =>
      staffSessionLookup.resolveStaffSession(tx, { businessUnitId: cafe, token, now }),
    );
    expect(found).toBeNull();
  });
});

describe('app.staff_sessions: isolation and database invariants', () => {
  it('shows no session to another tenant, and none outside a tenant transaction', async () => {
    await logIn();

    const seenByB = await withExplicitTenant(userDb, ORG_TENANT_B, ORG_USER_B, (tx) =>
      tx.execute(sql`select id from app.staff_sessions`),
    );
    expect(seenByB).toHaveLength(0);

    const outside = await userDb.execute(sql`select id from app.staff_sessions`);
    expect(outside).toHaveLength(0);
  });

  it('refuses a row of another tenant on insert', async () => {
    // RLS WITH CHECK: tenant A cannot write a session into tenant B.
    await expect(
      withExplicitTenant(userDb, ORG_TENANT_A, ORG_USER_A, (tx) =>
        tx.execute(
          sql`insert into app.staff_sessions (tenant_id, staff_member_id, business_unit_id, token_hash, started_at, expires_at)
              values (${ORG_TENANT_B}, ${ana.id}, ${cafe}, ${'a'.repeat(64)}, now(), now() + interval '1 hour')`,
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('gives the application roles no DELETE', async () => {
    await logIn();

    for (const db of [userDb, serviceDb]) {
      await expect(
        withExplicitTenant(db, ORG_TENANT_A, ORG_USER_A, (tx) =>
          tx.execute(sql`delete from app.staff_sessions`),
        ),
      ).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('enforces the shape of a row', async () => {
    const insert = (columns: {
      tokenHash?: string;
      expiresIn?: string;
      endedAt?: string | null;
      endedReason?: string | null;
    }) =>
      serviceDb.execute(
        sql`insert into app.staff_sessions (tenant_id, staff_member_id, business_unit_id, token_hash, started_at, expires_at, ended_at, ended_reason)
            values (${ORG_TENANT_A}, ${ana.id}, ${cafe}, ${columns.tokenHash ?? 'b'.repeat(64)},
                    now(), now() + ${columns.expiresIn ?? '1 hour'}::interval,
                    ${columns.endedAt ?? null}::timestamptz, ${columns.endedReason ?? null})`,
      );

    await expect(insert({ tokenHash: 'not-a-hash' })).rejects.toMatchObject({
      constraint_name: 'staff_sessions_token_hash_format_check',
    });
    await expect(insert({ expiresIn: '-1 hour' })).rejects.toMatchObject({
      constraint_name: 'staff_sessions_expiry_check',
    });
    await expect(
      insert({ endedAt: '2026-12-07T10:00:00Z', endedReason: 'bored' }),
    ).rejects.toMatchObject({ constraint_name: 'staff_sessions_ended_reason_check' });
    // Ended without a reason, and a reason without being ended.
    await expect(insert({ endedAt: '2026-12-07T10:00:00Z' })).rejects.toMatchObject({
      constraint_name: 'staff_sessions_ended_consistency_check',
    });
    await expect(insert({ endedReason: 'logout' })).rejects.toMatchObject({
      constraint_name: 'staff_sessions_ended_consistency_check',
    });

    // One token hash names one session.
    await insert({ tokenHash: 'c'.repeat(64) });
    await expect(insert({ tokenHash: 'c'.repeat(64) })).rejects.toMatchObject({
      code: '23505',
      constraint_name: 'staff_sessions_tenant_token_hash_unique',
    });
  });
});
