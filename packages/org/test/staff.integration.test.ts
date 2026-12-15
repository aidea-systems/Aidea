import {
  type BusinessUnitId,
  type LegalEntityId,
  type Oib,
  type StaffMemberId,
  isErr,
  isOk,
  parseOib,
  runWithTenantContext,
  unsafeBusinessUnitId,
  unsafeStaffMemberId,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { createLegalEntity, legalEntityLookup } from '@bi/financial';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_FAILED_PIN_ATTEMPTS,
  PIN_LOCKOUT_MS,
  type Pin,
  type StaffMember,
  createBusinessUnit,
  createStaffMember,
  deactivateBusinessUnit,
  deactivateStaffMember,
  findStaffMemberById,
  listStaffMembers,
  parsePin,
  reactivateStaffMember,
  setStaffPin,
  staffDirectory,
  updateStaffMember,
  verifyStaffPin,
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
 * Staff members and their PINs against the real database. The clock the
 * PIN check uses is a variable of this file, so lockouts are tested by
 * moving it, not by waiting.
 */

const OIB_COMPANY_1 = '18683136487';
const OIB_COMPANY_2 = '12345678903';
const OIB_PERSON = '98765432106';
const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';
const START = new Date('2026-12-07T09:00:00.000Z');

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;

let now: Date;
const deps = { clock: () => now };

/** One company with two venues, set up before every test. */
let cafe: BusinessUnitId;
let restaurant: BusinessUnitId;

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

function oib(value: string): Oib {
  const r = parseOib(value);
  if (!isOk(r)) throw new Error('fixture OIB is invalid');
  return r.value;
}

async function legalEntity(as: As, name: string, oibRaw: string): Promise<LegalEntityId> {
  const r = await as(() => createLegalEntity(userDb, { name, oib: oib(oibRaw) }));
  if (!isOk(r)) throw new Error(`fixture legal entity: ${JSON.stringify(r.error)}`);
  return r.value.id;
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

/** Ana, who works at the cafe with PIN 4821, unless overridden. */
async function staff(
  overrides: Partial<Parameters<typeof createStaffMember>[1]> = {},
): Promise<StaffMember> {
  const r = await asA(() =>
    createStaffMember(userDb, {
      name: 'Ana',
      pin: pin('4821'),
      businessUnitIds: [cafe],
      ...overrides,
    }),
  );
  if (!isOk(r)) throw new Error(`fixture staff: ${JSON.stringify(r.error)}`);
  return r.value;
}

const find = (id: StaffMemberId, as: As = asA) =>
  as(() => withTenantTx(userDb, (tx) => findStaffMemberById(tx, id)));

const verify = (
  staffMemberId: StaffMemberId,
  pinValue: string,
  businessUnitId: BusinessUnitId = cafe,
  as: As = asA,
) => as(() => verifyStaffPin(userDb, deps, { businessUnitId, staffMemberId, pin: pin(pinValue) }));

/** The kind of a PIN check's outcome, for compact assertions. */
async function outcome(staffMemberId: StaffMemberId, pinValue: string): Promise<string> {
  const r = await verify(staffMemberId, pinValue);
  if (isOk(r)) return 'ok';
  return r.error.kind === 'WrongPin' ? `wrong:${r.error.attemptsLeft}` : r.error.kind;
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
  const company = await legalEntity(asA, 'Ugostiteljstvo d.o.o.', OIB_COMPANY_1);
  cafe = await unit(asA, company, 'Caffe bar Centar');
  restaurant = await unit(asA, company, 'Restoran');
});

describe('createStaffMember', () => {
  it('creates a person with their venues and never gives the PIN back', async () => {
    const r = await asA(() =>
      createStaffMember(userDb, {
        name: 'Ana',
        pin: pin('4821'),
        oib: oib(OIB_PERSON),
        businessUnitIds: [cafe, restaurant],
        metadata: { role: 'waiter' },
      }),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;

    expect(r.value).toMatchObject({
      tenantId: ORG_TENANT_A,
      name: 'Ana',
      oib: OIB_PERSON,
      pinLockedUntil: null,
      // A new staff member holds no permission until an owner gives one (ADR 0026, decision 16).
      permissions: [],
      isActive: true,
      metadata: { role: 'waiter' },
    });
    expect([...r.value.businessUnitIds].sort()).toEqual([cafe, restaurant].sort());
    expect(JSON.stringify(r.value)).not.toContain('4821');
    expect(r.value).not.toHaveProperty('pinHash');
    expect(await find(r.value.id)).toEqual(r.value);

    // What is stored is a salted hash, not the PIN.
    const rows = (await serviceDb.execute(
      sql`select pin_hash from app.staff_members where id = ${r.value.id}`,
    )) as unknown as Array<{ pin_hash: string }>;
    expect(rows[0]?.pin_hash.startsWith('scrypt:')).toBe(true);
    expect(rows[0]?.pin_hash).not.toContain('4821');
  });

  it('accepts a person with no OIB and no venue yet', async () => {
    const created = await staff({ name: 'Novi', businessUnitIds: [] });
    expect(created).toMatchObject({ oib: null, businessUnitIds: [] });
  });

  it('assigns one person to venues of different companies of the same owner', async () => {
    const other = await legalEntity(asA, 'Gradnja d.o.o.', OIB_COMPANY_2);
    const site = await unit(asA, other, 'Gradilište');
    const created = await staff({ businessUnitIds: [cafe, site] });
    expect([...created.businessUnitIds].sort()).toEqual([cafe, site].sort());
  });

  it('refuses a name or an OIB that is already taken', async () => {
    await staff({ name: 'Ana', oib: oib(OIB_PERSON) });

    const sameName = await asA(() => createStaffMember(userDb, { name: 'ANA', pin: pin('1111') }));
    expect(isErr(sameName) && sameName.error).toEqual({
      kind: 'StaffNameAlreadyExists',
      name: 'ANA',
    });

    const sameOib = await asA(() =>
      createStaffMember(userDb, { name: 'Ana druga', pin: pin('1111'), oib: oib(OIB_PERSON) }),
    );
    expect(isErr(sameOib) && sameOib.error).toEqual({
      kind: 'StaffOibAlreadyExists',
      oib: OIB_PERSON,
    });

    // Two people may share a PIN: it is only ever checked against one person.
    const samePin = await staff({ name: 'Marko', pin: pin('4821') });
    expect(samePin.name).toBe('Marko');
  });

  it('refuses a venue that is missing, closed or in another tenant', async () => {
    const missing = unsafeBusinessUnitId(UNKNOWN_ID);
    const notFound = await asA(() =>
      createStaffMember(userDb, { name: 'Ana', pin: pin('4821'), businessUnitIds: [missing] }),
    );
    expect(isErr(notFound) && notFound.error).toEqual({
      kind: 'BusinessUnitNotFound',
      businessUnitId: missing,
    });

    const fromB = await asB(() =>
      createStaffMember(userDb, { name: 'Ana', pin: pin('4821'), businessUnitIds: [cafe] }),
    );
    expect(isErr(fromB) && fromB.error.kind).toBe('BusinessUnitNotFound');

    await asA(() => deactivateBusinessUnit(userDb, restaurant));
    const closed = await asA(() =>
      createStaffMember(userDb, { name: 'Ana', pin: pin('4821'), businessUnitIds: [restaurant] }),
    );
    expect(isErr(closed) && closed.error).toEqual({
      kind: 'BusinessUnitInactive',
      businessUnitId: restaurant,
    });
  });
});

describe('updateStaffMember', () => {
  it('renames, sets and removes the OIB, and replaces the list of venues', async () => {
    const ana = await staff();
    const update = (fields: Parameters<typeof updateStaffMember>[2]) =>
      asA(() => updateStaffMember(userDb, ana.id, fields));

    const renamed = await update({ name: 'Ana K.', oib: oib(OIB_PERSON) });
    expect(isOk(renamed) && renamed.value).toMatchObject({ name: 'Ana K.', oib: OIB_PERSON });

    const moved = await update({ businessUnitIds: [restaurant] });
    expect(isOk(moved) && moved.value.businessUnitIds).toEqual([restaurant]);

    const both = await update({ businessUnitIds: [cafe, restaurant], oib: null });
    expect(isOk(both) && both.value.oib).toBeNull();
    expect(isOk(both) && [...both.value.businessUnitIds].sort()).toEqual([cafe, restaurant].sort());

    // Assigning the cafe again reused its row instead of adding a second one.
    const rows = (await serviceDb.execute(
      sql`select count(*)::int as n from app.staff_business_units where staff_member_id = ${ana.id}`,
    )) as unknown as Array<{ n: number }>;
    expect(rows[0]?.n).toBe(2);

    const noop = await update({});
    expect(isOk(noop) && isOk(both) && noop.value).toEqual(isOk(both) ? both.value : null);
  });

  it('keeps an assignment whose venue was closed later, but adds none to a closed venue', async () => {
    const ana = await staff({ businessUnitIds: [cafe] });
    await asA(() => deactivateBusinessUnit(userDb, cafe));

    const kept = await asA(() => updateStaffMember(userDb, ana.id, { businessUnitIds: [cafe] }));
    expect(isOk(kept) && kept.value.businessUnitIds).toEqual([cafe]);

    const marko = await staff({ name: 'Marko', businessUnitIds: [] });
    const added = await asA(() => updateStaffMember(userDb, marko.id, { businessUnitIds: [cafe] }));
    expect(isErr(added) && added.error).toEqual({
      kind: 'BusinessUnitInactive',
      businessUnitId: cafe,
    });
  });

  it('refuses a person who does not exist or has left, and a taken name', async () => {
    const missing = unsafeStaffMemberId(UNKNOWN_ID);
    const notFound = await asA(() => updateStaffMember(userDb, missing, { name: 'x' }));
    expect(isErr(notFound) && notFound.error).toEqual({ kind: 'StaffMemberNotFound', id: missing });

    const ana = await staff();
    const marko = await staff({ name: 'Marko' });
    const taken = await asA(() => updateStaffMember(userDb, marko.id, { name: 'ana' }));
    expect(isErr(taken) && taken.error).toEqual({ kind: 'StaffNameAlreadyExists', name: 'ana' });

    await asA(() => deactivateStaffMember(userDb, ana.id));
    const inactive = await asA(() => updateStaffMember(userDb, ana.id, { name: 'x' }));
    expect(isErr(inactive) && inactive.error).toEqual({
      kind: 'CannotUpdateInactiveStaffMember',
      id: ana.id,
    });
  });
});

describe('staff permissions', () => {
  it('are given at creation, replaced whole by an update, and never doubled', async () => {
    const created = await asA(() =>
      createStaffMember(userDb, {
        name: 'Mia',
        pin: pin('4821'),
        businessUnitIds: [cafe],
        permissions: ['take-back-cash', 'take-back-cash'],
      }),
    );
    if (!isOk(created)) throw new Error('fixture staff');
    expect(created.value.permissions).toEqual(['take-back-cash']);

    const both = await asA(() =>
      updateStaffMember(userDb, created.value.id, {
        permissions: ['cancel-receipts', 'take-back-cash'],
      }),
    );
    expect(isOk(both) && [...both.value.permissions].sort()).toEqual([
      'cancel-receipts',
      'take-back-cash',
    ]);
    const none = await asA(() => updateStaffMember(userDb, created.value.id, { permissions: [] }));
    expect(isOk(none) && none.value.permissions).toEqual([]);
    // Leaving them out of an update leaves them as they are.
    await asA(() =>
      updateStaffMember(userDb, created.value.id, { permissions: ['cancel-receipts'] }),
    );
    const renamed = await asA(() =>
      updateStaffMember(userDb, created.value.id, { name: 'Mia K.' }),
    );
    expect(isOk(renamed) && renamed.value.permissions).toEqual(['cancel-receipts']);
  });

  it('are refused by the database when they are not on the list', async () => {
    const created = await asA(() =>
      createStaffMember(userDb, { name: 'Mia', pin: pin('4821'), businessUnitIds: [cafe] }),
    );
    if (!isOk(created)) throw new Error('fixture staff');

    await expect(
      superuserDb.execute(
        sql`update app.staff_members set permissions = array['sell-at-cost'] where id = ${created.value.id}`,
      ),
    ).rejects.toMatchObject({ code: '23514', constraint_name: 'staff_members_permissions_check' });
  });
});

describe('deactivateStaffMember / reactivateStaffMember', () => {
  it('takes a person out and brings them back with their venues and their PIN', async () => {
    const ana = await staff({ businessUnitIds: [cafe, restaurant] });

    const off = await asA(() => deactivateStaffMember(userDb, ana.id, 'left'));
    if (!isOk(off)) throw new Error('deactivate failed');
    expect(off.value.isActive).toBe(false);
    expect(await outcome(ana.id, '4821')).toBe('StaffMemberNotFound');

    const again = await asA(() => deactivateStaffMember(userDb, ana.id));
    expect(isOk(again) && again.value).toEqual(off.value);

    const on = await asA(() => reactivateStaffMember(userDb, ana.id, 'came back'));
    if (!isOk(on)) throw new Error('reactivate failed');
    expect(on.value).toMatchObject({ isActive: true, deactivatedAt: null });
    expect(on.value.businessUnitIds).toHaveLength(2);
    expect(on.value.metadata.lifecycle_history).toMatchObject([
      { event: 'deactivate', reason: 'left' },
      { event: 'reactivate', reason: 'came back' },
    ]);
    expect(await outcome(ana.id, '4821')).toBe('ok');
  });
});

describe('listStaffMembers', () => {
  it('lists by name, gives the pick list of a venue, hides those who left and pages', async () => {
    const marko = await staff({ name: 'Marko', businessUnitIds: [cafe, restaurant] });
    const ana = await staff({ name: 'Ana', businessUnitIds: [cafe] });
    const iva = await staff({ name: 'Iva', businessUnitIds: [restaurant] });
    const gone = await staff({ name: 'Zoran', businessUnitIds: [cafe] });
    await asA(() => deactivateStaffMember(userDb, gone.id));

    const list = (
      filters: Parameters<typeof listStaffMembers>[1],
      cursor: Parameters<typeof listStaffMembers>[2] = null,
      limit = 50,
    ) => asA(() => withTenantTx(userDb, (tx) => listStaffMembers(tx, filters, cursor, limit)));
    const ids = async (...args: Parameters<typeof list>) =>
      (await list(...args)).staffMembers.map((s) => s.id);

    expect(await ids({})).toEqual([ana.id, iva.id, marko.id]);
    expect(await ids({ includeInactive: true })).toEqual([ana.id, iva.id, marko.id, gone.id]);
    expect(await ids({ businessUnitId: cafe })).toEqual([ana.id, marko.id]);
    expect(await ids({ businessUnitId: restaurant })).toEqual([iva.id, marko.id]);

    const pageOne = await list({}, null, 2);
    expect(pageOne.staffMembers.map((s) => s.id)).toEqual([ana.id, iva.id]);
    const pageTwo = await list({}, pageOne.nextCursor, 2);
    expect(pageTwo.staffMembers.map((s) => s.id)).toEqual([marko.id]);
    expect(pageTwo.nextCursor).toBeNull();
  });
});

describe('staffDirectory (the interface other modules call)', () => {
  it('names the people who work at a venue, and says nothing else about them', async () => {
    const marko = await staff({ name: 'Marko', businessUnitIds: [cafe, restaurant] });
    const ana = await staff({ name: 'Ana', oib: oib(OIB_PERSON), businessUnitIds: [cafe] });
    await staff({ name: 'Iva', businessUnitIds: [restaurant] });
    const gone = await staff({ name: 'Zoran', businessUnitIds: [cafe] });
    await asA(() => deactivateStaffMember(userDb, gone.id));

    const at = (businessUnitId: BusinessUnitId, as: As = asA) =>
      as(() => withTenantTx(userDb, (tx) => staffDirectory.listStaffAtUnit(tx, businessUnitId)));

    // By name; a name and an id, and no OIB or PIN state.
    expect(await at(cafe)).toEqual([
      { id: ana.id, name: 'Ana' },
      { id: marko.id, name: 'Marko' },
    ]);
    expect((await at(restaurant)).map((person) => person.name)).toEqual(['Iva', 'Marko']);
    // Another tenant sees nobody, and a venue that is not there has nobody.
    expect(await at(cafe, asB)).toEqual([]);
    expect(await at(UNKNOWN_ID as BusinessUnitId)).toEqual([]);
  });
});

describe('verifyStaffPin', () => {
  it('accepts the right PIN and returns the person without any secret', async () => {
    const ana = await staff();
    const r = await verify(ana.id, '4821');
    expect(isOk(r) && r.value).toMatchObject({ id: ana.id, name: 'Ana', pinLockedUntil: null });
    if (isOk(r)) expect(JSON.stringify(r.value)).not.toContain('scrypt');
  });

  it('counts wrong PINs down and locks the person on the fifth', async () => {
    const ana = await staff();

    expect(await outcome(ana.id, '0000')).toBe('wrong:4');
    expect(await outcome(ana.id, '0001')).toBe('wrong:3');
    expect(await outcome(ana.id, '0002')).toBe('wrong:2');
    expect(await outcome(ana.id, '0003')).toBe('wrong:1');

    const fifth = await verify(ana.id, '0004');
    expect(isErr(fifth) && fifth.error).toEqual({
      kind: 'StaffPinLocked',
      lockedUntil: new Date(START.getTime() + PIN_LOCKOUT_MS),
    });
    expect((await find(ana.id))?.pinLockedUntil).toEqual(
      new Date(START.getTime() + PIN_LOCKOUT_MS),
    );
  });

  it('accepts nothing during a lockout, and a guess does not extend it', async () => {
    const ana = await staff();
    for (let i = 0; i < MAX_FAILED_PIN_ATTEMPTS; i += 1) await verify(ana.id, '0000');
    const lockedUntil = new Date(START.getTime() + PIN_LOCKOUT_MS);

    now = new Date(START.getTime() + 60_000);
    const right = await verify(ana.id, '4821');
    expect(isErr(right) && right.error).toEqual({ kind: 'StaffPinLocked', lockedUntil });
    expect(await outcome(ana.id, '0000')).toBe('StaffPinLocked');

    // One millisecond before the end it still holds; at the end it is over.
    now = new Date(lockedUntil.getTime() - 1);
    expect(await outcome(ana.id, '4821')).toBe('StaffPinLocked');
    now = lockedUntil;
    expect(await outcome(ana.id, '4821')).toBe('ok');
    expect((await find(ana.id))?.pinLockedUntil).toBeNull();
  });

  it('gives five fresh tries after a lockout has run out', async () => {
    const ana = await staff();
    for (let i = 0; i < MAX_FAILED_PIN_ATTEMPTS; i += 1) await verify(ana.id, '0000');

    now = new Date(START.getTime() + PIN_LOCKOUT_MS + 1);
    expect(await outcome(ana.id, '0000')).toBe('wrong:4');
  });

  it('forgets earlier wrong tries after a right one', async () => {
    const ana = await staff();
    for (let i = 0; i < MAX_FAILED_PIN_ATTEMPTS - 1; i += 1) await verify(ana.id, '0000');
    expect(await outcome(ana.id, '4821')).toBe('ok');
    expect(await outcome(ana.id, '0000')).toBe('wrong:4');
  });

  it('says only "not here" for anyone who cannot identify themselves at that venue, and counts nothing', async () => {
    const ana = await staff({ businessUnitIds: [cafe] });
    const missing = unsafeStaffMemberId(UNKNOWN_ID);

    const cases = [
      await verify(missing, '4821'), // no such person
      await verify(ana.id, '4821', restaurant), // not assigned to this venue
      await verify(ana.id, '0000', restaurant), // wrong PIN there is not even looked at
      await verify(ana.id, '4821', unsafeBusinessUnitId(UNKNOWN_ID)), // no such venue
      await verify(ana.id, '4821', cafe, asB), // another tenant
    ];
    expect(cases.map((r) => (isErr(r) ? r.error.kind : 'ok'))).toEqual(
      Array.from({ length: 5 }, () => 'StaffMemberNotFound'),
    );

    // None of that used up a try.
    expect(await outcome(ana.id, '0000')).toBe('wrong:4');

    await asA(() => deactivateBusinessUnit(userDb, cafe));
    expect(await outcome(ana.id, '4821')).toBe('StaffMemberNotFound');
  });

  it('cannot be beaten by guessing in parallel', async () => {
    const ana = await staff();

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => outcome(ana.id, `000${i}`)),
    );

    // Whatever order they ran in: four counted tries, then the lockout.
    expect([...results].sort()).toEqual(
      [
        'StaffPinLocked',
        'StaffPinLocked',
        'StaffPinLocked',
        'StaffPinLocked',
        'wrong:1',
        'wrong:2',
        'wrong:3',
        'wrong:4',
      ].sort(),
    );
    expect(await outcome(ana.id, '4821')).toBe('StaffPinLocked');
  });
});

describe('setStaffPin', () => {
  it('replaces the PIN at once and lets a locked-out person back in', async () => {
    const ana = await staff();
    for (let i = 0; i < MAX_FAILED_PIN_ATTEMPTS; i += 1) await verify(ana.id, '0000');
    expect(await outcome(ana.id, '4821')).toBe('StaffPinLocked');

    const r = await asA(() => setStaffPin(userDb, ana.id, pin('9090')));
    expect(isOk(r) && r.value.pinLockedUntil).toBeNull();
    if (isOk(r)) expect(JSON.stringify(r.value)).not.toContain('9090');

    expect(await outcome(ana.id, '4821')).toBe('wrong:4');
    expect(await outcome(ana.id, '9090')).toBe('ok');
  });

  it('refuses a person who does not exist or has left', async () => {
    const missing = unsafeStaffMemberId(UNKNOWN_ID);
    const notFound = await asA(() => setStaffPin(userDb, missing, pin('9090')));
    expect(isErr(notFound) && notFound.error).toEqual({ kind: 'StaffMemberNotFound', id: missing });

    const ana = await staff();
    await asA(() => deactivateStaffMember(userDb, ana.id));
    const inactive = await asA(() => setStaffPin(userDb, ana.id, pin('9090')));
    expect(isErr(inactive) && inactive.error.kind).toBe('CannotUpdateInactiveStaffMember');
  });
});

describe('staff: tenant isolation and what the database refuses', () => {
  it('shows another tenant nobody and lets it change nobody', async () => {
    const ana = await staff();

    expect(await find(ana.id, asB)).toBeNull();
    const list = await asB(() =>
      withTenantTx(userDb, (tx) => listStaffMembers(tx, { includeInactive: true }, null, 50)),
    );
    expect(list.staffMembers).toEqual([]);

    const writes = await asB(async () => [
      await updateStaffMember(userDb, ana.id, { name: 'x' }),
      await setStaffPin(userDb, ana.id, pin('0000')),
      await deactivateStaffMember(userDb, ana.id),
    ]);
    expect(writes.every(isErr)).toBe(true);

    // The PIN tenant B tried to set did not take.
    expect(await outcome(ana.id, '4821')).toBe('ok');

    // Tenant B may have its own Ana.
    const theirs = await asB(() => createStaffMember(userDb, { name: 'Ana', pin: pin('4821') }));
    expect(isOk(theirs)).toBe(true);
  });

  it('gives the application role no way to delete staff or their assignments', async () => {
    const ana = await staff();
    for (const statement of [
      sql`delete from app.staff_business_units where staff_member_id = ${ana.id}`,
      sql`delete from app.staff_members where id = ${ana.id}`,
    ]) {
      await expect(asA(() => withTenantTx(userDb, (tx) => tx.execute(statement)))).rejects.toThrow(
        /permission denied/,
      );
    }
    expect(await find(ana.id)).not.toBeNull();
  });

  it('refuses a malformed row written directly', async () => {
    const attempts: Array<[ReturnType<typeof sql>, string]> = [
      [
        sql`insert into app.staff_members (tenant_id, name, pin_hash) values (${ORG_TENANT_A}, ' Ana', 'x')`,
        'staff_members_name_check',
      ],
      [
        sql`insert into app.staff_members (tenant_id, name, oib, pin_hash) values (${ORG_TENANT_A}, 'Raw', '123', 'x')`,
        'staff_members_oib_length_check',
      ],
      [
        sql`insert into app.staff_members (tenant_id, name, pin_hash, failed_pin_attempts) values (${ORG_TENANT_A}, 'Raw', 'x', -1)`,
        'staff_members_failed_pin_attempts_check',
      ],
    ];
    for (const [statement, constraint] of attempts) {
      let caught: unknown;
      try {
        await serviceDb.execute(statement);
      } catch (e: unknown) {
        caught = e;
      }
      expect((caught as Record<string, unknown> | undefined)?.constraint_name).toBe(constraint);
    }
  });
});
