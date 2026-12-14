import {
  type AccessGrantId,
  type BusinessUnitId,
  type LegalEntityId,
  isErr,
  isOk,
  parseOib,
  runWithTenantContext,
  unsafeAccessGrantId,
  unsafeBusinessUnitId,
  unsafeLegalEntityId,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { createLegalEntity, legalEntityLookup } from '@bi/financial';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type AccessGrant,
  type AccessGrantDeps,
  type GrantPlace,
  createBusinessUnit,
  deactivateBusinessUnit,
  findAccessGrantById,
  grantRole,
  listStandingGrantsOfUser,
  revokeGrant,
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
 * Access grants against the real database: handing a role out at the
 * group, a company or a venue, taking it back, and the rule that the
 * last one who manages access stays. See "AccessGrant" in
 * docs/modules/org.md and ADR 0026.
 *
 * `org` does not know which roles exist, so the list here is this
 * file's own: `owner` manages access, the other two do not.
 */

const OIB_ONE = '18683136487';
const OIB_TWO = '33333333335';
const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';

/** The people roles are handed to. They need not exist anywhere. */
const MARTA = '00000000-0000-0000-0000-00000000c1d1';
const IVAN = '00000000-0000-0000-0000-00000000c1d2';

const deps: AccessGrantDeps = {
  roles: {
    has: (roleId) => ['owner', 'manager', 'cleaner'].includes(roleId),
    managesAccess: (roleId) => roleId === 'owner',
  },
  legalEntities: legalEntityLookup,
};

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;

/** Tenant A: a company with a hotel, the lobby bar inside it, and a cafe. Tenant B: one venue. */
let company: LegalEntityId;
let hotel: BusinessUnitId;
let lobbyBar: BusinessUnitId;
let cafe: BusinessUnitId;
let companyOfB: LegalEntityId;
let venueOfB: BusinessUnitId;

type As = <T>(fn: () => Promise<T>) => Promise<T>;
const asA: As = (fn) =>
  runWithTenantContext({ tenantId: ORG_TENANT_A, userId: ORG_USER_A, roles: [] }, fn);
const asB: As = (fn) =>
  runWithTenantContext({ tenantId: ORG_TENANT_B, userId: ORG_USER_B, roles: [] }, fn);

const GROUP: GrantPlace = { kind: 'group' };
const at = (businessUnitId: BusinessUnitId, withOutlets = false): GrantPlace => ({
  kind: 'unit',
  businessUnitId,
  withOutlets,
});

async function legalEntity(as: As, name: string, oib: string): Promise<LegalEntityId> {
  const parsed = parseOib(oib);
  if (!isOk(parsed)) throw new Error('bad fixture OIB');
  const r = await as(() => createLegalEntity(userDb, { name, oib: parsed.value }));
  if (!isOk(r)) throw new Error(`fixture legal entity: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

async function unit(
  as: As,
  legalEntityId: LegalEntityId,
  name: string,
  parentUnitId?: BusinessUnitId,
): Promise<BusinessUnitId> {
  const r = await as(() =>
    createBusinessUnit(
      userDb,
      { legalEntities: legalEntityLookup, modules: fixtureRegistry, presets: fixturePresets },
      {
        legalEntityId,
        name,
        industry: 'hotel',
        ...(parentUnitId === undefined ? {} : { parentUnitId }),
      },
    ),
  );
  if (!isOk(r)) throw new Error(`fixture business unit: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

const give = (userId: string, roleId: string, place: GrantPlace, as: As = asA) =>
  as(() => grantRole(userDb, deps, { userId, roleId, place }));

/** Hand a role out and return the grant; for set-up that must work. */
async function given(userId: string, roleId: string, place: GrantPlace): Promise<AccessGrant> {
  const r = await give(userId, roleId, place);
  if (!isOk(r)) throw new Error(`fixture grant: ${JSON.stringify(r.error)}`);
  return r.value;
}

const takeBack = (id: AccessGrantId, as: As = asA) => as(() => revokeGrant(userDb, deps, { id }));

const standingOf = (userId: string, as: As = asA) =>
  as(() => withTenantTx(userDb, (tx) => listStandingGrantsOfUser(tx, userId)));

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
  company = await legalEntity(asA, 'Hoteli d.o.o.', OIB_ONE);
  hotel = await unit(asA, company, 'Hotel Dunav');
  lobbyBar = await unit(asA, company, 'Lobby bar', hotel);
  cafe = await unit(asA, company, 'Caffe bar Centar');
  companyOfB = await legalEntity(asB, 'Drugi d.o.o.', OIB_ONE);
  venueOfB = await unit(asB, companyOfB, 'Hotel B');
});

describe('grantRole', () => {
  it('hands a role out at the group, a company and a venue', async () => {
    const atGroup = await given(MARTA, 'owner', GROUP);
    const atCompany = await given(MARTA, 'manager', { kind: 'company', legalEntityId: company });
    const atVenue = await given(MARTA, 'cleaner', at(hotel, true));

    expect(atGroup).toMatchObject({
      tenantId: ORG_TENANT_A,
      userId: MARTA,
      roleId: 'owner',
      place: { kind: 'group' },
      grantedBy: ORG_USER_A,
      revokedAt: null,
      revokedBy: null,
    });
    expect(atCompany.place).toEqual({ kind: 'company', legalEntityId: company });
    expect(atVenue.place).toEqual({ kind: 'unit', businessUnitId: hotel, withOutlets: true });

    expect((await standingOf(MARTA)).map((grant) => grant.id)).toEqual([
      atGroup.id,
      atCompany.id,
      atVenue.id,
    ]);
    expect(await standingOf(IVAN)).toEqual([]);
  });

  it('returns the grant already held when asked again', async () => {
    const first = await given(MARTA, 'manager', at(hotel));
    const again = await given(MARTA, 'manager', at(hotel));

    expect(again.id).toBe(first.id);
    expect(await standingOf(MARTA)).toHaveLength(1);
  });

  it('lets one person hold different roles at different venues, and one role at several', async () => {
    await given(MARTA, 'manager', at(hotel));
    await given(MARTA, 'cleaner', at(cafe));
    await given(MARTA, 'cleaner', at(hotel));

    expect(
      (await standingOf(MARTA)).map((grant) => [
        grant.roleId,
        grant.place.kind === 'unit' ? grant.place.businessUnitId : null,
      ]),
    ).toEqual([
      ['manager', hotel],
      ['cleaner', cafe],
      ['cleaner', hotel],
    ]);
  });

  it('refuses the same role at the same venue with the other reach', async () => {
    const held = await given(MARTA, 'manager', at(hotel));

    const r = await give(MARTA, 'manager', at(hotel, true));

    expect(isErr(r) && r.error).toEqual({
      kind: 'RoleAlreadyHeldWithOtherReach',
      grantId: held.id,
    });
    expect(await standingOf(MARTA)).toHaveLength(1);
  });

  it.each(['waiter', 'Owner', 'not a role', ''])('refuses the unknown role %j', async (roleId) => {
    const r = await give(MARTA, roleId, GROUP);

    expect(isErr(r) && r.error).toEqual({ kind: 'UnknownRole', roleId });
  });

  it('refuses a venue or company that does not exist', async () => {
    const venue = at(unsafeBusinessUnitId(UNKNOWN_ID));
    const nowhere: GrantPlace = { kind: 'company', legalEntityId: unsafeLegalEntityId(UNKNOWN_ID) };

    const atVenue = await give(MARTA, 'manager', venue);
    const atCompany = await give(MARTA, 'manager', nowhere);

    expect(isErr(atVenue) && atVenue.error).toEqual({ kind: 'PlaceNotFound', place: venue });
    expect(isErr(atCompany) && atCompany.error).toEqual({ kind: 'PlaceNotFound', place: nowhere });
  });

  it("reports another tenant's venue and company as not found, and writes nothing", async () => {
    const venue = at(venueOfB);
    const theirs: GrantPlace = { kind: 'company', legalEntityId: companyOfB };

    const atVenue = await give(MARTA, 'manager', venue);
    const atCompany = await give(MARTA, 'manager', theirs);

    expect(isErr(atVenue) && atVenue.error).toEqual({ kind: 'PlaceNotFound', place: venue });
    expect(isErr(atCompany) && atCompany.error).toEqual({ kind: 'PlaceNotFound', place: theirs });
    expect(await standingOf(MARTA)).toEqual([]);
    expect(await standingOf(MARTA, asB)).toEqual([]);
  });

  it('refuses a venue or company that is closed', async () => {
    const closedVenue = await asA(() => deactivateBusinessUnit(userDb, cafe));
    expect(isOk(closedVenue)).toBe(true);
    const other = await legalEntity(asA, 'Zatvoreni d.o.o.', OIB_TWO);
    // No service closes a company yet; the row is marked as one would.
    await superuserDb.execute(
      sql`update app.legal_entities set is_active = false, deactivated_at = now() where id = ${other}::uuid`,
    );

    const atVenue = await give(MARTA, 'manager', at(cafe));
    const atCompany = await give(MARTA, 'manager', { kind: 'company', legalEntityId: other });

    expect(isErr(atVenue) && atVenue.error.kind).toBe('PlaceInactive');
    expect(isErr(atCompany) && atCompany.error.kind).toBe('PlaceInactive');
  });

  it('refuses "and its outlets" at an outlet, and allows the outlet itself', async () => {
    const withOutlets = await give(MARTA, 'manager', at(lobbyBar, true));
    const plain = await give(MARTA, 'manager', at(lobbyBar));

    expect(isErr(withOutlets) && withOutlets.error).toEqual({
      kind: 'OutletHasNoOutlets',
      businessUnitId: lobbyBar,
    });
    expect(isOk(plain)).toBe(true);
  });

  it('throws on a user id that is not a UUID', async () => {
    await expect(give('marta', 'owner', GROUP)).rejects.toThrow('userId is not a UUID');
  });
});

describe('revokeGrant', () => {
  it('marks the grant with who and when, and it no longer stands', async () => {
    const grant = await given(MARTA, 'manager', at(hotel));

    const r = await takeBack(grant.id);

    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.id).toBe(grant.id);
    expect(r.value.revokedBy).toBe(ORG_USER_A);
    expect(r.value.revokedAt).toBeInstanceOf(Date);
    expect(await standingOf(MARTA)).toEqual([]);
  });

  it('returns a grant already taken back as it is', async () => {
    const grant = await given(MARTA, 'manager', at(hotel));
    const first = await takeBack(grant.id);
    const again = await takeBack(grant.id);

    expect(isOk(first) && isOk(again) && again.value.revokedAt).toEqual(
      isOk(first) && first.value.revokedAt,
    );
  });

  it('keeps the old grant as history when the role is handed out again', async () => {
    const old = await given(MARTA, 'manager', at(hotel));
    await takeBack(old.id);

    const fresh = await given(MARTA, 'manager', at(hotel, true));

    expect(fresh.id).not.toBe(old.id);
    expect((await standingOf(MARTA)).map((grant) => grant.id)).toEqual([fresh.id]);
    const kept = await asA(() => withTenantTx(userDb, (tx) => findAccessGrantById(tx, old.id)));
    expect(kept?.revokedAt).toBeInstanceOf(Date);
  });

  it('reports an unknown grant as not found', async () => {
    const id = unsafeAccessGrantId(UNKNOWN_ID);

    const r = await takeBack(id);

    expect(isErr(r) && r.error).toEqual({ kind: 'GrantNotFound', id });
  });

  it('refuses to take back the last grant at the group that manages access', async () => {
    const martas = await given(MARTA, 'owner', GROUP);
    const ivans = await given(IVAN, 'owner', GROUP);

    const first = await takeBack(ivans.id);
    const last = await takeBack(martas.id);

    expect(isOk(first)).toBe(true);
    expect(isErr(last) && last.error).toEqual({ kind: 'LastAccessManager', id: martas.id });
    expect(await standingOf(MARTA)).toHaveLength(1);
  });

  it('counts only grants at the group, and only roles that manage access', async () => {
    const owner = await given(MARTA, 'owner', GROUP);
    // Neither of these can hand out a role for the whole organisation.
    const managerAtGroup = await given(IVAN, 'manager', GROUP);
    const ownerOfCompany = await given(IVAN, 'owner', { kind: 'company', legalEntityId: company });

    const last = await takeBack(owner.id);

    expect(isErr(last) && last.error.kind).toBe('LastAccessManager');
    expect(isOk(await takeBack(managerAtGroup.id))).toBe(true);
    expect(isOk(await takeBack(ownerOfCompany.id))).toBe(true);
  });

  it('lets one of two owners go when both are taken back at once, never both', async () => {
    const martas = await given(MARTA, 'owner', GROUP);
    const ivans = await given(IVAN, 'owner', GROUP);
    // Two connections open before the race starts. Without this the
    // second call spends longer connecting than the first needs to
    // finish, and the two never meet.
    await Promise.all([
      asAppUser(sql`select pg_sleep(0.05)`),
      asAppUser(sql`select pg_sleep(0.05)`),
    ]);

    const results = await Promise.all([takeBack(martas.id), takeBack(ivans.id)]);

    expect(results.filter(isOk)).toHaveLength(1);
    const refused = results.filter(isErr);
    expect(refused.map((r) => r.error.kind)).toEqual(['LastAccessManager']);
    const standing = [...(await standingOf(MARTA)), ...(await standingOf(IVAN))];
    expect(standing).toHaveLength(1);
  });
});

describe('tenant isolation', () => {
  it("shows a tenant none of another tenant's grants", async () => {
    const grant = await given(MARTA, 'owner', GROUP);

    expect(await standingOf(MARTA, asB)).toEqual([]);
    const seen = await asB(() => withTenantTx(userDb, (tx) => findAccessGrantById(tx, grant.id)));
    expect(seen).toBeNull();
  });

  it("cannot take back another tenant's grant", async () => {
    const grant = await given(MARTA, 'manager', at(hotel));

    const r = await takeBack(grant.id, asB);

    expect(isErr(r) && r.error.kind).toBe('GrantNotFound');
    expect(await standingOf(MARTA)).toHaveLength(1);
  });

  it('refuses a row written for another tenant', async () => {
    await expect(
      asAppUser(sql`
        insert into app.access_grants (tenant_id, user_id, role_id, place_kind, granted_by)
        values (${ORG_TENANT_B}::uuid, ${MARTA}::uuid, 'owner', 'group', ${ORG_USER_A}::uuid)
      `),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('what the database itself holds', () => {
  it('lets the application take a grant back and change nothing else', async () => {
    const grant = await given(MARTA, 'manager', at(hotel));

    await expect(
      asAppUser(sql`update app.access_grants set role_id = 'owner' where id = ${grant.id}::uuid`),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      asAppUser(sql`update app.access_grants set with_outlets = true where id = ${grant.id}::uuid`),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      asAppUser(sql`delete from app.access_grants where id = ${grant.id}::uuid`),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('refuses any change to a grant that was taken back, for anyone', async () => {
    const grant = await given(MARTA, 'manager', at(hotel));
    await takeBack(grant.id);

    await expect(
      superuserDb.execute(
        sql`update app.access_grants set revoked_at = null, revoked_by = null where id = ${grant.id}::uuid`,
      ),
    ).rejects.toMatchObject({ code: '23000', constraint_name: 'access_grants_revoked_immutable' });
  });

  it('refuses a second standing grant of a role at a place', async () => {
    await given(MARTA, 'manager', at(hotel));
    await given(MARTA, 'manager', { kind: 'company', legalEntityId: company });
    await given(MARTA, 'manager', GROUP);
    const insert = (place: ReturnType<typeof sql>) =>
      superuserDb.execute(sql`
        insert into app.access_grants
          (tenant_id, user_id, role_id, place_kind, legal_entity_id, business_unit_id, granted_by)
        values (${ORG_TENANT_A}::uuid, ${MARTA}::uuid, 'manager', ${place}, ${ORG_USER_A}::uuid)
      `);

    await expect(insert(sql`'unit', null, ${hotel}::uuid`)).rejects.toMatchObject({
      code: '23505',
      constraint_name: 'access_grants_standing_at_unit_unique',
    });
    await expect(insert(sql`'company', ${company}::uuid, null`)).rejects.toMatchObject({
      code: '23505',
      constraint_name: 'access_grants_standing_at_company_unique',
    });
    await expect(insert(sql`'group', null, null`)).rejects.toMatchObject({
      code: '23505',
      constraint_name: 'access_grants_standing_at_group_unique',
    });
  });

  it('refuses a place that names too much or too little, and a malformed role', async () => {
    const insert = (values: ReturnType<typeof sql>) =>
      superuserDb.execute(sql`
        insert into app.access_grants
          (tenant_id, user_id, role_id, place_kind, legal_entity_id, business_unit_id, with_outlets, granted_by)
        values (${ORG_TENANT_A}::uuid, ${MARTA}::uuid, ${values}, ${ORG_USER_A}::uuid)
      `);
    const consistency = { code: '23514', constraint_name: 'access_grants_place_consistency_check' };

    await expect(insert(sql`'owner', 'group', null, ${hotel}::uuid, false`)).rejects.toMatchObject(
      consistency,
    );
    await expect(insert(sql`'owner', 'group', null, null, true`)).rejects.toMatchObject(
      consistency,
    );
    await expect(insert(sql`'owner', 'company', null, null, false`)).rejects.toMatchObject(
      consistency,
    );
    await expect(
      insert(sql`'owner', 'unit', ${company}::uuid, ${hotel}::uuid, false`),
    ).rejects.toMatchObject(consistency);
    // An unknown kind fits no branch of the consistency CHECK either;
    // which of the two refuses it first is Postgres's choice.
    await expect(insert(sql`'owner', 'region', null, null, false`)).rejects.toMatchObject({
      code: '23514',
    });
    await expect(insert(sql`'Front Office', 'group', null, null, false`)).rejects.toMatchObject({
      code: '23514',
      constraint_name: 'access_grants_role_id_format_check',
    });
  });
});
