import {
  type BusinessUnitId,
  type StaffMemberId,
  isErr,
  isOk,
  parseOib,
  runWithTenantContext,
  unsafeStaffMemberId,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { createLegalEntity, legalEntityLookup } from '@bi/financial';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type AccessGrantDeps,
  type Pin,
  USER_NAME_MAX_LENGTH,
  createBusinessUnit,
  createStaffMember,
  deactivateStaffMember,
  ensureUserProfile,
  findUserWithStaffMember,
  grantRoleToUser,
  listUserNames,
  listUsers,
  parsePin,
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
 * User profiles against the real database: what the organisation knows
 * about a signed-in user, the link to a staff member, and the rule that
 * a role is handed only to a user who has a profile. See "UserProfile"
 * in docs/modules/org.md and ADR 0026, decision 11.
 */

const OIB_COMPANY = '18683136487';
const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';

/** The users. They need not exist anywhere but here. */
const MARTA = '00000000-0000-0000-0000-00000000c1e1';
const IVAN = '00000000-0000-0000-0000-00000000c1e2';
const ZORA = '00000000-0000-0000-0000-00000000c1e3';

const grantDeps: AccessGrantDeps = {
  roles: { has: (roleId) => roleId === 'owner', managesAccess: (roleId) => roleId === 'owner' },
  legalEntities: legalEntityLookup,
};

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;

/** Tenant A: one venue with two staff members. Tenant B: one venue with one. */
let venue: BusinessUnitId;
let ana: StaffMemberId;
let bruno: StaffMemberId;
let staffOfB: StaffMemberId;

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

async function venueOf(as: As, name: string): Promise<BusinessUnitId> {
  const oib = parseOib(OIB_COMPANY);
  if (!isOk(oib)) throw new Error('bad fixture OIB');
  const company = await as(() =>
    createLegalEntity(userDb, { name: `${name} d.o.o.`, oib: oib.value }),
  );
  if (!isOk(company)) throw new Error('fixture legal entity');
  const unit = await as(() =>
    createBusinessUnit(
      userDb,
      { legalEntities: legalEntityLookup, modules: fixtureRegistry, presets: fixturePresets },
      { legalEntityId: company.value.id, name, industry: 'hotel' },
    ),
  );
  if (!isOk(unit)) throw new Error('fixture business unit');
  return unit.value.id;
}

async function staff(as: As, name: string, businessUnitId: BusinessUnitId): Promise<StaffMemberId> {
  const r = await as(() =>
    createStaffMember(userDb, { name, pin: pin('4821'), businessUnitIds: [businessUnitId] }),
  );
  if (!isOk(r)) throw new Error(`fixture staff: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

const ensure = (
  userId: string,
  rest: { displayName?: string; email?: string } = {},
  as: As = asA,
) => as(() => ensureUserProfile(userDb, { userId, ...rest }));

const update = (userId: string, fields: Parameters<typeof updateUserProfile>[2], as: As = asA) =>
  as(() => updateUserProfile(userDb, userId, fields));

const users = (as: As = asA) => as(() => withTenantTx(userDb, (tx) => listUsers(tx)));

/** A statement run as the application's user-mode role, inside tenant A. */
const asAppUser = (statement: ReturnType<typeof sql>) =>
  asA(() => withTenantTx(userDb, (tx) => tx.execute(statement)));

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
});

afterAll(async () => {
  await cleanupOrgTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupOrgTestData(superuserDb);
  venue = await venueOf(asA, 'Hotel Dunav');
  ana = await staff(asA, 'Ana', venue);
  bruno = await staff(asA, 'Bruno', venue);
  staffOfB = await staff(asB, 'Cvita', await venueOf(asB, 'Hotel B'));
});

describe('ensureUserProfile', () => {
  it('makes a profile with the name and the address given', async () => {
    const profile = await ensure(MARTA, {
      displayName: 'Marta Horvat',
      email: 'marta@example.com',
    });

    expect(profile).toMatchObject({
      tenantId: ORG_TENANT_A,
      userId: MARTA,
      displayName: 'Marta Horvat',
      email: 'marta@example.com',
      staffMemberId: null,
    });
  });

  it('makes a profile with nothing but the user, and fills what is empty later', async () => {
    const bare = await ensure(MARTA);
    const filled = await ensure(MARTA, { displayName: 'Marta', email: 'marta@example.com' });

    expect([bare.displayName, bare.email]).toEqual([null, null]);
    expect([filled.displayName, filled.email]).toEqual(['Marta', 'marta@example.com']);
    expect(await users()).toHaveLength(1);
  });

  it('never overwrites a name or an address that is there', async () => {
    await ensure(MARTA, { displayName: 'Marta Horvat', email: 'marta@example.com' });
    await update(MARTA, { displayName: 'Marta H.' });

    const again = await ensure(MARTA, { displayName: 'Someone else', email: 'other@example.com' });

    expect([again.displayName, again.email]).toEqual(['Marta H.', 'marta@example.com']);
  });

  it('makes one profile when asked twice at once', async () => {
    await Promise.all([
      asAppUser(sql`select pg_sleep(0.05)`),
      asAppUser(sql`select pg_sleep(0.05)`),
    ]);

    const both = await Promise.all([
      ensure(MARTA, { displayName: 'Marta' }),
      ensure(MARTA, { email: 'marta@example.com' }),
    ]);

    expect(await users()).toHaveLength(1);
    // Each call filled what it brought, whichever came first.
    const [only] = await users();
    expect([only?.profile.displayName, only?.profile.email]).toEqual([
      'Marta',
      'marta@example.com',
    ]);
    expect(both.map((profile) => profile.userId)).toEqual([MARTA, MARTA]);
  });

  it('throws on what a tool should have checked itself', async () => {
    await expect(ensure('marta')).rejects.toThrow('userId is not a UUID');
    await expect(ensure(MARTA, { displayName: ' Marta ' })).rejects.toThrow('the name is');
    await expect(
      ensure(MARTA, { displayName: 'x'.repeat(USER_NAME_MAX_LENGTH + 1) }),
    ).rejects.toThrow('the name is');
    await expect(ensure(MARTA, { email: 'a@' })).rejects.toThrow('the address is');
  });
});

describe('updateUserProfile', () => {
  beforeEach(async () => {
    await ensure(MARTA, { displayName: 'Marta', email: 'marta@example.com' });
    await ensure(IVAN, { displayName: 'Ivan' });
  });

  it('changes the name, and clears it with null', async () => {
    const renamed = await update(MARTA, { displayName: 'Marta Horvat' });
    const cleared = await update(MARTA, { displayName: null });

    expect(isOk(renamed) && renamed.value.displayName).toBe('Marta Horvat');
    expect(isOk(cleared) && cleared.value.displayName).toBeNull();
    // The address is not this operation's to change.
    expect(isOk(cleared) && cleared.value.email).toBe('marta@example.com');
  });

  it('returns the profile as it is for an empty change', async () => {
    const before = await update(MARTA, {});
    const again = await update(MARTA, {});

    expect(isOk(before) && isOk(again) && again.value).toEqual(isOk(before) && before.value);
  });

  it.each(['', ' Marta', 'Marta ', 'x'.repeat(USER_NAME_MAX_LENGTH + 1)])(
    'refuses the name %j',
    async (displayName) => {
      const r = await update(MARTA, { displayName });

      expect(isErr(r) && r.error).toEqual({
        kind: 'InvalidUserName',
        maxLength: USER_NAME_MAX_LENGTH,
      });
    },
  );

  it('links a staff member, shows their name, and unlinks with null', async () => {
    const linked = await update(MARTA, { staffMemberId: ana });
    expect(isOk(linked) && linked.value.staffMemberId).toBe(ana);

    const mine = await asA(() => withTenantTx(userDb, (tx) => findUserWithStaffMember(tx, MARTA)));
    expect(mine?.staffMember).toEqual({ id: ana, name: 'Ana' });

    const unlinked = await update(MARTA, { staffMemberId: null });
    expect(isOk(unlinked) && unlinked.value.staffMemberId).toBeNull();
  });

  it('refuses a staff member who is already another user', async () => {
    await update(MARTA, { staffMemberId: ana });

    const r = await update(IVAN, { staffMemberId: ana });

    expect(isErr(r) && r.error).toEqual({
      kind: 'StaffMemberAlreadyLinked',
      staffMemberId: ana,
      userId: MARTA,
    });
    // Linking the one already linked changes nothing and is no error.
    expect(isOk(await update(MARTA, { staffMemberId: ana }))).toBe(true);
    // Once freed, the other user can take it.
    await update(MARTA, { staffMemberId: bruno });
    expect(isOk(await update(IVAN, { staffMemberId: ana }))).toBe(true);
  });

  it('links one of two users who ask for the same staff member at once', async () => {
    await Promise.all([
      asAppUser(sql`select pg_sleep(0.05)`),
      asAppUser(sql`select pg_sleep(0.05)`),
    ]);

    const results = await Promise.all([
      update(MARTA, { staffMemberId: ana }),
      update(IVAN, { staffMemberId: ana }),
    ]);

    expect(results.filter(isOk)).toHaveLength(1);
    const refused = results.filter(isErr);
    expect(refused.map((r) => r.error.kind)).toEqual(['StaffMemberAlreadyLinked']);
    const linked = (await users()).filter((user) => user.profile.staffMemberId === ana);
    expect(linked).toHaveLength(1);
  });

  it('reports a staff member that is unknown, inactive or of another tenant as not found', async () => {
    const closed = await asA(() => deactivateStaffMember(userDb, bruno));
    expect(isOk(closed)).toBe(true);

    for (const staffMemberId of [unsafeStaffMemberId(UNKNOWN_ID), bruno, staffOfB]) {
      const r = await update(MARTA, { staffMemberId });
      expect(isErr(r) && r.error).toEqual({ kind: 'StaffMemberNotFound', staffMemberId });
    }
  });

  it('keeps a link when the staff member is deactivated afterwards', async () => {
    await update(MARTA, { staffMemberId: ana });
    await asA(() => deactivateStaffMember(userDb, ana));

    const [marta] = (await users()).filter((user) => user.profile.userId === MARTA);

    expect(marta?.staffMember).toEqual({ id: ana, name: 'Ana' });
    // And the name can still be changed without touching the link.
    expect(isOk(await update(MARTA, { displayName: 'Marta H.' }))).toBe(true);
  });

  it('reports a user without a profile, and an id that is not one, as not found', async () => {
    for (const userId of [ZORA, 'zora']) {
      const r = await update(userId, { displayName: 'Zora' });
      expect(isErr(r) && r.error).toEqual({ kind: 'UserNotFound', userId });
    }
  });
});

describe('listUsers and listUserNames', () => {
  it('lists users by name, the nameless last, each with what they hold', async () => {
    await ensure(MARTA, { displayName: 'marta', email: 'marta@example.com' });
    await ensure(IVAN, { displayName: 'Ivan' });
    await ensure(ZORA, { email: 'zora@example.com' });
    await update(IVAN, { staffMemberId: ana });
    const granted = await asA(() =>
      grantRoleToUser(userDb, grantDeps, {
        userId: MARTA,
        roleId: 'owner',
        place: { kind: 'group' },
      }),
    );
    expect(isOk(granted)).toBe(true);

    const listed = await users();

    expect(
      listed.map((user) => [
        user.profile.displayName,
        user.staffMember?.name ?? null,
        user.grants.map((grant) => grant.roleId),
      ]),
    ).toEqual([
      ['Ivan', 'Ana', []],
      ['marta', null, ['owner']],
      [null, null, []],
    ]);
  });

  it('gives each user an id and a name, and nothing else', async () => {
    await ensure(MARTA, { displayName: 'Marta', email: 'marta@example.com' });
    await ensure(ZORA, { email: 'zora@example.com' });

    const names = await asA(() => withTenantTx(userDb, (tx) => listUserNames(tx)));

    expect(names).toEqual([
      { userId: MARTA, name: 'Marta' },
      { userId: ZORA, name: null },
    ]);
  });
});

describe('grantRoleToUser', () => {
  const give = (userId: string) =>
    asA(() =>
      grantRoleToUser(userDb, grantDeps, { userId, roleId: 'owner', place: { kind: 'group' } }),
    );

  it('hands a role to a user of the organisation', async () => {
    await ensure(MARTA);

    const r = await give(MARTA);

    expect(isOk(r) && r.value).toMatchObject({
      userId: MARTA,
      roleId: 'owner',
      grantedBy: ORG_USER_A,
    });
  });

  it('refuses an id that names no user here, and writes nothing', async () => {
    await ensure(MARTA, {}, asB);

    for (const userId of [ZORA, MARTA, 'not-an-id']) {
      const r = await give(userId);
      expect(isErr(r) && r.error).toEqual({ kind: 'UserNotFound', userId });
    }
    const grants = await superuserDb.execute(
      sql`select 1 from app.access_grants where tenant_id = ${ORG_TENANT_A}::uuid`,
    );
    expect(grants).toHaveLength(0);
  });

  it('passes on the refusals of handing out a role', async () => {
    await ensure(MARTA);

    const r = await asA(() =>
      grantRoleToUser(userDb, grantDeps, {
        userId: MARTA,
        roleId: 'waiter',
        place: { kind: 'group' },
      }),
    );

    expect(isErr(r) && r.error).toEqual({ kind: 'UnknownRole', roleId: 'waiter' });
  });
});

describe('tenant isolation', () => {
  it("shows a tenant none of another tenant's users, and lets it change none", async () => {
    await ensure(MARTA, { displayName: 'Marta' });

    expect(await users(asB)).toEqual([]);
    const r = await update(MARTA, { displayName: 'Taken' }, asB);
    expect(isErr(r) && r.error.kind).toBe('UserNotFound');
    expect((await users())[0]?.profile.displayName).toBe('Marta');
  });

  it('keeps one user apart in two tenants', async () => {
    await ensure(MARTA, { displayName: 'Marta here' });
    await ensure(MARTA, { displayName: 'Marta there' }, asB);

    expect((await users()).map((user) => user.profile.displayName)).toEqual(['Marta here']);
    expect((await users(asB)).map((user) => user.profile.displayName)).toEqual(['Marta there']);
  });
});

describe('what the database itself holds', () => {
  it('refuses a delete, a second link to one staff member, and a name it would not show', async () => {
    await ensure(MARTA);
    await ensure(IVAN);
    await update(MARTA, { staffMemberId: ana });

    await expect(
      asAppUser(sql`delete from app.user_profiles where user_id = ${MARTA}::uuid`),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      superuserDb.execute(
        sql`update app.user_profiles set staff_member_id = ${ana}::uuid where user_id = ${IVAN}::uuid`,
      ),
    ).rejects.toMatchObject({
      code: '23505',
      constraint_name: 'user_profiles_staff_member_unique',
    });
    await expect(
      superuserDb.execute(
        sql`update app.user_profiles set display_name = ' Marta' where user_id = ${MARTA}::uuid`,
      ),
    ).rejects.toMatchObject({ code: '23514', constraint_name: 'user_profiles_display_name_check' });
    await expect(
      superuserDb.execute(
        sql`update app.user_profiles set email = 'a' where user_id = ${MARTA}::uuid`,
      ),
    ).rejects.toMatchObject({ code: '23514', constraint_name: 'user_profiles_email_check' });
  });
});
