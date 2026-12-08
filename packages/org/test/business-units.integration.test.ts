import {
  type LegalEntityId,
  type TimeZone,
  isErr,
  isOk,
  parseOib,
  parseTimeZone,
  runWithTenantContext,
  unsafeBusinessUnitId,
  unsafeLegalEntityId,
} from '@bi/core';
import { type Database, withExplicitTenant } from '@bi/db';
import { createLegalEntity, legalEntityLookup } from '@bi/financial';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BUSINESS_UNIT_ADDRESS_MAX_LENGTH,
  BUSINESS_UNIT_CITY_MAX_LENGTH,
  BUSINESS_UNIT_NAME_MAX_LENGTH,
  type Industry,
  businessUnitLookup,
  createBusinessUnit,
  deactivateBusinessUnit,
  findBusinessUnitById,
  listBusinessUnits,
  reactivateBusinessUnit,
  updateBusinessUnit,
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
 * Business units end to end against the real database.
 *
 * The financial module is wired in the way the composition root wires it:
 * legal-entity fixtures are created through its `createLegalEntity`
 * service, and `createBusinessUnit` receives its real `legalEntityLookup`.
 * That is why `@bi/financial` is a devDependency of this package while
 * the production code only imports `@bi/financial-api`.
 */

// Known-valid OIBs (MOD 11,10).
const OIB_1 = '18683136487';
const OIB_2 = '12345678903';
const OIB_3 = '98765432106';

const deps = {
  legalEntities: legalEntityLookup,
  modules: fixtureRegistry,
  presets: fixturePresets,
};
const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
  await cleanupOrgTestData(superuserDb);
});
afterAll(async () => {
  await cleanupOrgTestData(superuserDb);
});
beforeEach(async () => {
  await cleanupOrgTestData(superuserDb);
});

const asA = <T>(fn: () => Promise<T>): Promise<T> =>
  runWithTenantContext({ tenantId: ORG_TENANT_A, userId: ORG_USER_A, roles: [] }, fn);
const asB = <T>(fn: () => Promise<T>): Promise<T> =>
  runWithTenantContext({ tenantId: ORG_TENANT_B, userId: ORG_USER_B, roles: [] }, fn);

async function legalEntity(as: typeof asA, name: string, oibRaw: string): Promise<LegalEntityId> {
  const oib = parseOib(oibRaw);
  if (!isOk(oib)) throw new Error('bad fixture OIB');
  const result = await as(() => createLegalEntity(userDb, { name, oib: oib.value }));
  if (!isOk(result)) throw new Error(`fixture legal entity: ${JSON.stringify(result.error)}`);
  return result.value.id;
}

/** A unit with no parent. `hotel` is the fixture industry that switches nothing on. */
async function unit(
  as: typeof asA,
  legalEntityId: LegalEntityId,
  name: string,
  industry: Industry = 'hotel',
) {
  const result = await as(() =>
    createBusinessUnit(userDb, deps, { legalEntityId, name, industry }),
  );
  if (!isOk(result)) throw new Error(`fixture business unit: ${JSON.stringify(result.error)}`);
  return result.value;
}

async function unitCount(tenantId: string): Promise<unknown> {
  const rows = await superuserDb.execute(
    sql`select count(*)::int as n from app.business_units where tenant_id = ${tenantId}`,
  );
  return rows[0]?.n;
}

function zone(name: string): TimeZone {
  const parsed = parseTimeZone(name);
  if (!isOk(parsed)) throw new Error(`bad fixture time zone ${name}`);
  return parsed.value;
}

function historyOf(metadata: Record<string, unknown>): unknown[] {
  const history = metadata.lifecycle_history;
  return Array.isArray(history) ? history : [];
}

describe('createBusinessUnit', () => {
  it('creates an active unit under a legal entity of the caller tenant', async () => {
    const le = await legalEntity(asA, 'Ugostiteljstvo d.o.o.', OIB_1);

    const result = await asA(() =>
      createBusinessUnit(userDb, deps, {
        legalEntityId: le,
        name: 'Caffe bar Centar',
        industry: 'cafe',
        metadata: { seats: 40 },
      }),
    );

    if (!isOk(result)) throw new Error(`unexpected err: ${JSON.stringify(result.error)}`);
    expect(result.value).toMatchObject({
      tenantId: ORG_TENANT_A,
      legalEntityId: le,
      name: 'Caffe bar Centar',
      industry: 'cafe',
      // What is left out: no parent, no location, a day that starts at
      // midnight, on Croatian time.
      parentUnitId: null,
      city: null,
      address: null,
      businessDayStartHour: 0,
      timeZone: 'Europe/Zagreb',
      isActive: true,
      deactivatedAt: null,
      metadata: { seats: 40 },
    });
  });

  it('stores where the venue is and when its business day starts', async () => {
    const le = await legalEntity(asA, 'Ugostiteljstvo d.o.o.', OIB_1);

    const result = await asA(() =>
      createBusinessUnit(userDb, deps, {
        legalEntityId: le,
        name: 'Noćni klub Aurora',
        industry: 'nightclub',
        city: 'Osijek',
        address: 'Županijska 12',
        businessDayStartHour: 18,
        timeZone: zone('Europe/London'),
      }),
    );

    if (!isOk(result)) throw new Error(`unexpected err: ${JSON.stringify(result.error)}`);
    expect(result.value).toMatchObject({
      industry: 'nightclub',
      city: 'Osijek',
      address: 'Županijska 12',
      businessDayStartHour: 18,
      timeZone: 'Europe/London',
    });
    const reread = await withExplicitTenant(userDb, ORG_TENANT_A, ORG_USER_A, (tx) =>
      findBusinessUnitById(tx, result.value.id),
    );
    expect(reread).toEqual(result.value);
  });

  it('reports an unknown legal entity as not found', async () => {
    const missing = unsafeLegalEntityId(UNKNOWN_ID);
    const result = await asA(() =>
      createBusinessUnit(userDb, deps, {
        legalEntityId: missing,
        name: 'Nowhere',
        industry: 'cafe',
      }),
    );
    expect(isErr(result) && result.error).toEqual({
      kind: 'LegalEntityNotFound',
      legalEntityId: missing,
    });
  });

  it('reports a legal entity of another tenant as not found and inserts nothing', async () => {
    const foreign = await legalEntity(asB, 'Tuđa firma d.o.o.', OIB_1);

    const result = await asA(() =>
      createBusinessUnit(userDb, deps, {
        legalEntityId: foreign,
        name: 'Uljez',
        industry: 'cafe',
      }),
    );

    expect(isErr(result) && result.error.kind).toBe('LegalEntityNotFound');
    const rows = await superuserDb.execute(
      sql`select count(*)::int as n from app.business_units where legal_entity_id = ${foreign}`,
    );
    expect(rows[0]?.n).toBe(0);
  });

  it('reports an inactive legal entity as not found', async () => {
    const le = await legalEntity(asA, 'Ugašena d.o.o.', OIB_1);
    await superuserDb.execute(
      sql`update app.legal_entities set is_active = false, deactivated_at = now() where id = ${le}`,
    );

    const result = await asA(() =>
      createBusinessUnit(userDb, deps, {
        legalEntityId: le,
        name: 'Zatvoreno',
        industry: 'cafe',
      }),
    );
    expect(isErr(result) && result.error.kind).toBe('LegalEntityNotFound');
  });

  it('rejects a name already used in the tenant, ignoring case and across legal entities', async () => {
    const le1 = await legalEntity(asA, 'Prva d.o.o.', OIB_1);
    const le2 = await legalEntity(asA, 'Druga d.o.o.', OIB_2);
    await unit(asA, le1, 'Caffe bar Šetalište');

    const result = await asA(() =>
      createBusinessUnit(userDb, deps, {
        legalEntityId: le2,
        name: 'CAFFE BAR ŠETALIŠTE',
        industry: 'cafe',
      }),
    );

    expect(isErr(result) && result.error).toEqual({
      kind: 'BusinessUnitNameAlreadyExists',
      name: 'CAFFE BAR ŠETALIŠTE',
    });
  });

  it('still counts a deactivated unit when checking the name', async () => {
    const le = await legalEntity(asA, 'Prva d.o.o.', OIB_1);
    const closed = await unit(asA, le, 'Ljetna terasa');
    await asA(() => deactivateBusinessUnit(userDb, closed.id));

    const result = await asA(() =>
      createBusinessUnit(userDb, deps, {
        legalEntityId: le,
        name: 'Ljetna terasa',
        industry: 'cafe',
      }),
    );
    expect(isErr(result) && result.error.kind).toBe('BusinessUnitNameAlreadyExists');
  });

  it('allows the same name in another tenant', async () => {
    const leA = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const leB = await legalEntity(asB, 'B d.o.o.', OIB_1);
    await unit(asA, leA, 'Restoran Stari grad');

    const result = await asB(() =>
      createBusinessUnit(userDb, deps, {
        legalEntityId: leB,
        name: 'Restoran Stari grad',
        industry: 'restaurant',
      }),
    );
    expect(isOk(result)).toBe(true);
  });
});

describe('createBusinessUnit - outlets', () => {
  it('creates an outlet inside a unit of the same legal entity', async () => {
    const le = await legalEntity(asA, 'Hoteli d.o.o.', OIB_1);
    const hotel = await unit(asA, le, 'Hotel Dunav');

    const result = await asA(() =>
      createBusinessUnit(userDb, deps, {
        legalEntityId: le,
        name: 'Restoran Dunav',
        industry: 'restaurant',
        parentUnitId: hotel.id,
      }),
    );

    if (!isOk(result)) throw new Error(`unexpected err: ${JSON.stringify(result.error)}`);
    expect(result.value).toMatchObject({
      legalEntityId: le,
      industry: 'restaurant',
      parentUnitId: hotel.id,
    });
  });

  it('reports a parent that is unknown or in another tenant as not found, and creates nothing', async () => {
    const le = await legalEntity(asA, 'Hoteli d.o.o.', OIB_1);
    const leB = await legalEntity(asB, 'Tuđi hoteli d.o.o.', OIB_1);
    const foreign = await unit(asB, leB, 'Hotel Drava');

    for (const parentUnitId of [unsafeBusinessUnitId(UNKNOWN_ID), foreign.id]) {
      const result = await asA(() =>
        createBusinessUnit(userDb, deps, {
          legalEntityId: le,
          name: 'Lobby bar',
          industry: 'cafe',
          parentUnitId,
        }),
      );
      expect(isErr(result) && result.error).toEqual({ kind: 'ParentUnitNotFound', parentUnitId });
    }
    expect(await unitCount(ORG_TENANT_A)).toBe(0);
  });

  it('rejects a deactivated parent', async () => {
    const le = await legalEntity(asA, 'Hoteli d.o.o.', OIB_1);
    const hotel = await unit(asA, le, 'Hotel Dunav');
    await asA(() => deactivateBusinessUnit(userDb, hotel.id));

    const result = await asA(() =>
      createBusinessUnit(userDb, deps, {
        legalEntityId: le,
        name: 'Lobby bar',
        industry: 'cafe',
        parentUnitId: hotel.id,
      }),
    );
    expect(isErr(result) && result.error).toEqual({
      kind: 'ParentUnitInactive',
      parentUnitId: hotel.id,
    });
  });

  it('rejects a parent that belongs to another legal entity', async () => {
    const le1 = await legalEntity(asA, 'Hoteli d.o.o.', OIB_1);
    const le2 = await legalEntity(asA, 'Ugostiteljstvo d.o.o.', OIB_2);
    const hotel = await unit(asA, le1, 'Hotel Dunav');

    const result = await asA(() =>
      createBusinessUnit(userDb, deps, {
        legalEntityId: le2,
        name: 'Restoran Dunav',
        industry: 'restaurant',
        parentUnitId: hotel.id,
      }),
    );

    expect(isErr(result) && result.error).toEqual({
      kind: 'ParentUnitInAnotherLegalEntity',
      parentUnitId: hotel.id,
    });
    expect(await unitCount(ORG_TENANT_A)).toBe(1);
  });

  it('rejects a parent that is itself an outlet', async () => {
    const le = await legalEntity(asA, 'Hoteli d.o.o.', OIB_1);
    const hotel = await unit(asA, le, 'Hotel Dunav');
    const restaurant = await asA(() =>
      createBusinessUnit(userDb, deps, {
        legalEntityId: le,
        name: 'Restoran Dunav',
        industry: 'restaurant',
        parentUnitId: hotel.id,
      }),
    );
    if (!isOk(restaurant)) throw new Error('unexpected err');

    const result = await asA(() =>
      createBusinessUnit(userDb, deps, {
        legalEntityId: le,
        name: 'Vinski bar',
        industry: 'cafe',
        parentUnitId: restaurant.value.id,
      }),
    );
    expect(isErr(result) && result.error).toEqual({
      kind: 'ParentUnitIsAnOutlet',
      parentUnitId: restaurant.value.id,
    });
  });
});

describe('tenant isolation (RLS)', () => {
  it('hides a unit from another tenant on read, list and write', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const mine = await unit(asA, le, 'Noćni klub Aurora');

    const found = await withExplicitTenant(userDb, ORG_TENANT_B, ORG_USER_B, (tx) =>
      findBusinessUnitById(tx, mine.id),
    );
    expect(found).toBeNull();

    const page = await withExplicitTenant(userDb, ORG_TENANT_B, ORG_USER_B, (tx) =>
      listBusinessUnits(tx, { includeInactive: true }, null, 50),
    );
    expect(page.businessUnits).toEqual([]);

    const renamed = await asB(() => updateBusinessUnit(userDb, mine.id, { name: 'Oteto' }));
    expect(isErr(renamed) && renamed.error.kind).toBe('BusinessUnitNotFound');
    const closed = await asB(() => deactivateBusinessUnit(userDb, mine.id, 'not mine'));
    expect(isErr(closed) && closed.error.kind).toBe('BusinessUnitNotFound');

    const untouched = await withExplicitTenant(userDb, ORG_TENANT_A, ORG_USER_A, (tx) =>
      findBusinessUnitById(tx, mine.id),
    );
    expect(untouched).toMatchObject({ name: 'Noćni klub Aurora', isActive: true, metadata: {} });
  });

  it('shows no rows outside a tenant transaction, even on a connection that has run one', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    await unit(asA, le, 'Caffe bar Centar');

    // The fixtures above ran tenant transactions on this pool, so its
    // connections now read the tenant GUC as '' rather than NULL. The
    // policy must treat that as "no tenant" and match nothing, not raise.
    const rows = await userDb.execute(sql`select id from app.business_units`);
    expect(rows).toHaveLength(0);
  });
});

describe('updateBusinessUnit', () => {
  it('renames and replaces metadata', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Caffe bar Centar');

    const result = await asA(() =>
      updateBusinessUnit(userDb, created.id, { name: 'Caffe bar Korzo', metadata: { floor: 1 } }),
    );

    if (!isOk(result)) throw new Error(`unexpected err: ${JSON.stringify(result.error)}`);
    expect(result.value).toMatchObject({ name: 'Caffe bar Korzo', metadata: { floor: 1 } });
    expect(result.value.legalEntityId).toBe(le);
    expect(result.value.updatedAt.getTime()).toBeGreaterThanOrEqual(created.updatedAt.getTime());
  });

  it('changes location and business day, and clears city and address with null', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Caffe bar Centar');

    const set = await asA(() =>
      updateBusinessUnit(userDb, created.id, {
        city: 'Vukovar',
        address: 'Trg Republike 1',
        businessDayStartHour: 6,
      }),
    );
    if (!isOk(set)) throw new Error(`unexpected err: ${JSON.stringify(set.error)}`);
    expect(set.value).toMatchObject({
      name: 'Caffe bar Centar',
      city: 'Vukovar',
      address: 'Trg Republike 1',
      businessDayStartHour: 6,
    });

    // Leaving a key out keeps the value; null clears it.
    const cleared = await asA(() => updateBusinessUnit(userDb, created.id, { address: null }));
    if (!isOk(cleared)) throw new Error('unexpected err');
    expect(cleared.value).toMatchObject({
      city: 'Vukovar',
      address: null,
      businessDayStartHour: 6,
    });
  });

  it('changes the time zone', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Caffe bar Centar');
    expect(created.timeZone).toBe('Europe/Zagreb');

    const result = await asA(() =>
      updateBusinessUnit(userDb, created.id, { timeZone: zone('America/New_York') }),
    );
    expect(isOk(result) && result.value.timeZone).toBe('America/New_York');
  });

  it('changes the industry without touching the module switches', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    // The fixture preset for `cafe` switches two modules on.
    const created = await unit(asA, le, 'Caffe bar Centar', 'cafe');
    const switchesOn = async () => {
      const rows = await superuserDb.execute(
        sql`select module_key from app.business_unit_modules
            where business_unit_id = ${created.id} and is_enabled order by module_key`,
      );
      return rows.map((r) => r.module_key);
    };
    expect(await switchesOn()).toEqual(['catalog', 'till']);

    const result = await asA(() => updateBusinessUnit(userDb, created.id, { industry: 'hotel' }));

    expect(isOk(result) && result.value.industry).toBe('hotel');
    expect(await switchesOn()).toEqual(['catalog', 'till']);
  });

  it('treats an empty change as a no-op that returns the current state', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Caffe bar Centar');

    const result = await asA(() => updateBusinessUnit(userDb, created.id, {}));

    if (!isOk(result)) throw new Error('unexpected err');
    expect(result.value.updatedAt.getTime()).toBe(created.updatedAt.getTime());
  });

  it('lets a unit change only the letter case of its own name', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const created = await unit(asA, le, 'caffe bar centar');

    const result = await asA(() =>
      updateBusinessUnit(userDb, created.id, { name: 'Caffe Bar Centar' }),
    );
    expect(isOk(result) && result.value.name).toBe('Caffe Bar Centar');
  });

  it('rejects a rename to a name another unit holds', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    await unit(asA, le, 'Restoran Stari grad');
    const other = await unit(asA, le, 'Caffe bar Centar');

    const result = await asA(() =>
      updateBusinessUnit(userDb, other.id, { name: 'restoran stari grad' }),
    );
    expect(isErr(result) && result.error).toEqual({
      kind: 'BusinessUnitNameAlreadyExists',
      name: 'restoran stari grad',
    });
  });

  it('rejects editing a deactivated unit', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Caffe bar Centar');
    await asA(() => deactivateBusinessUnit(userDb, created.id));

    const result = await asA(() => updateBusinessUnit(userDb, created.id, { name: 'Novo ime' }));
    expect(isErr(result) && result.error.kind).toBe('CannotUpdateInactiveBusinessUnit');
  });

  it('reports an unknown id as not found', async () => {
    const result = await asA(() =>
      updateBusinessUnit(userDb, unsafeBusinessUnitId(UNKNOWN_ID), { name: 'X' }),
    );
    expect(isErr(result) && result.error.kind).toBe('BusinessUnitNotFound');
  });
});

describe('deactivateBusinessUnit / reactivateBusinessUnit', () => {
  it('deactivates and reactivates, recording each reason', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Ljetna terasa');

    const closed = await asA(() => deactivateBusinessUnit(userDb, created.id, 'end of season'));
    if (!isOk(closed)) throw new Error('unexpected err');
    expect(closed.value.isActive).toBe(false);
    expect(closed.value.deactivatedAt).not.toBeNull();

    const reopened = await asA(() => reactivateBusinessUnit(userDb, created.id, 'new season'));
    if (!isOk(reopened)) throw new Error('unexpected err');
    expect(reopened.value.isActive).toBe(true);
    expect(reopened.value.deactivatedAt).toBeNull();
    expect(historyOf(reopened.value.metadata)).toMatchObject([
      { event: 'deactivate', reason: 'end of season' },
      { event: 'reactivate', reason: 'new season' },
    ]);
  });

  it('is idempotent: repeating without a reason changes nothing, with a reason only adds history', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Ljetna terasa');
    const first = await asA(() => deactivateBusinessUnit(userDb, created.id, 'first'));
    if (!isOk(first)) throw new Error('unexpected err');

    const silent = await asA(() => deactivateBusinessUnit(userDb, created.id));
    if (!isOk(silent)) throw new Error('unexpected err');
    expect(historyOf(silent.value.metadata)).toHaveLength(1);
    expect(silent.value.updatedAt.getTime()).toBe(first.value.updatedAt.getTime());

    const again = await asA(() => deactivateBusinessUnit(userDb, created.id, 'second'));
    if (!isOk(again)) throw new Error('unexpected err');
    expect(historyOf(again.value.metadata)).toHaveLength(2);
    expect(again.value.deactivatedAt?.getTime()).toBe(first.value.deactivatedAt?.getTime());
  });

  it('reports an unknown id as not found', async () => {
    const id = unsafeBusinessUnitId(UNKNOWN_ID);
    const closed = await asA(() => deactivateBusinessUnit(userDb, id));
    const reopened = await asA(() => reactivateBusinessUnit(userDb, id));
    expect(isErr(closed) && closed.error.kind).toBe('BusinessUnitNotFound');
    expect(isErr(reopened) && reopened.error.kind).toBe('BusinessUnitNotFound');
  });
});

describe('listBusinessUnits', () => {
  it('orders by name, filters by legal entity and hides inactive units by default', async () => {
    const le1 = await legalEntity(asA, 'Prva d.o.o.', OIB_1);
    const le2 = await legalEntity(asA, 'Druga d.o.o.', OIB_2);
    await unit(asA, le1, 'Restoran Stari grad');
    await unit(asA, le1, 'Caffe bar Centar');
    const closed = await unit(asA, le1, 'Ljetna terasa');
    await unit(asA, le2, 'Noćni klub Aurora');
    await asA(() => deactivateBusinessUnit(userDb, closed.id));

    const names = async (filters: Parameters<typeof listBusinessUnits>[1]) => {
      const page = await withExplicitTenant(userDb, ORG_TENANT_A, ORG_USER_A, (tx) =>
        listBusinessUnits(tx, filters, null, 50),
      );
      return page.businessUnits.map((u) => u.name);
    };

    expect(await names({})).toEqual([
      'Caffe bar Centar',
      'Noćni klub Aurora',
      'Restoran Stari grad',
    ]);
    expect(await names({ includeInactive: true })).toEqual([
      'Caffe bar Centar',
      'Ljetna terasa',
      'Noćni klub Aurora',
      'Restoran Stari grad',
    ]);
    expect(await names({ legalEntityId: le1 })).toEqual([
      'Caffe bar Centar',
      'Restoran Stari grad',
    ]);
    expect(await names({ legalEntityId: le2 })).toEqual(['Noćni klub Aurora']);
  });

  it('pages forward with the cursor without repeating or skipping', async () => {
    const le = await legalEntity(asA, 'Prva d.o.o.', OIB_3);
    for (const name of ['Bar C', 'Bar A', 'Bar B']) await unit(asA, le, name);

    const first = await withExplicitTenant(userDb, ORG_TENANT_A, ORG_USER_A, (tx) =>
      listBusinessUnits(tx, {}, null, 2),
    );
    expect(first.businessUnits.map((u) => u.name)).toEqual(['Bar A', 'Bar B']);
    expect(first.nextCursor).not.toBeNull();

    const second = await withExplicitTenant(userDb, ORG_TENANT_A, ORG_USER_A, (tx) =>
      listBusinessUnits(tx, {}, first.nextCursor, 2),
    );
    expect(second.businessUnits.map((u) => u.name)).toEqual(['Bar C']);
    expect(second.nextCursor).toBeNull();
  });
});

describe('database invariants', () => {
  it('rejects a name with surrounding whitespace, an empty name and an over-long name', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const tooLong = 'x'.repeat(BUSINESS_UNIT_NAME_MAX_LENGTH + 1);

    for (const name of [' Caffe bar', 'Caffe bar\t', '', tooLong]) {
      await expect(
        asA(() => createBusinessUnit(userDb, deps, { legalEntityId: le, name, industry: 'cafe' })),
      ).rejects.toMatchObject({ code: '23514', constraint_name: 'business_units_name_check' });
    }
    // Exactly at the limit is accepted.
    const atLimit = await asA(() =>
      createBusinessUnit(userDb, deps, {
        legalEntityId: le,
        name: 'x'.repeat(BUSINESS_UNIT_NAME_MAX_LENGTH),
        industry: 'cafe',
      }),
    );
    expect(isOk(atLimit)).toBe(true);
  });

  it('rejects is_active and deactivated_at that disagree', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Caffe bar Centar');

    await expect(
      serviceDb.execute(
        sql`update app.business_units set is_active = false where id = ${created.id}`,
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint_name: 'business_units_deactivation_consistency_check',
    });
  });

  it('rejects a legal entity id that does not exist', async () => {
    await expect(
      serviceDb.execute(
        sql`insert into app.business_units (tenant_id, legal_entity_id, name, industry)
            values (${ORG_TENANT_A}, ${UNKNOWN_ID}, 'Bez firme', 'cafe')`,
      ),
    ).rejects.toMatchObject({ code: '23503', constraint_name: 'business_units_legal_entity_fk' });
  });

  it('rejects an industry outside the fixed list', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Caffe bar Centar');

    await expect(
      serviceDb.execute(
        sql`update app.business_units set industry = 'bakery' where id = ${created.id}`,
      ),
    ).rejects.toMatchObject({ code: '23514', constraint_name: 'business_units_industry_check' });
    await expect(
      serviceDb.execute(
        sql`insert into app.business_units (tenant_id, legal_entity_id, name)
            values (${ORG_TENANT_A}, ${le}, 'Bez djelatnosti')`,
      ),
    ).rejects.toMatchObject({ code: '23502', column_name: 'industry' });
  });

  it('rejects a business day start hour outside 0 to 23', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Caffe bar Centar');

    for (const hour of [-1, 24]) {
      await expect(
        asA(() => updateBusinessUnit(userDb, created.id, { businessDayStartHour: hour })),
      ).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'business_units_business_day_start_hour_check',
      });
    }
    const lastHour = await asA(() =>
      updateBusinessUnit(userDb, created.id, { businessDayStartHour: 23 }),
    );
    expect(isOk(lastHour) && lastHour.value.businessDayStartHour).toBe(23);
  });

  it('rejects a city or address that is untrimmed, empty or over-long', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Caffe bar Centar');
    const longCity = 'x'.repeat(BUSINESS_UNIT_CITY_MAX_LENGTH + 1);
    const longAddress = 'x'.repeat(BUSINESS_UNIT_ADDRESS_MAX_LENGTH + 1);

    const bad: { city?: string; address?: string }[] = [
      { city: ' Osijek' },
      { city: '' },
      { city: longCity },
      { address: 'Županijska 12\n' },
      { address: '' },
      { address: longAddress },
    ];
    for (const fields of bad) {
      await expect(asA(() => updateBusinessUnit(userDb, created.id, fields))).rejects.toMatchObject(
        { code: '23514', constraint_name: 'business_units_location_check' },
      );
    }
    // Exactly at the limits is accepted.
    const atLimit = await asA(() =>
      updateBusinessUnit(userDb, created.id, {
        city: 'x'.repeat(BUSINESS_UNIT_CITY_MAX_LENGTH),
        address: 'x'.repeat(BUSINESS_UNIT_ADDRESS_MAX_LENGTH),
      }),
    );
    expect(isOk(atLimit)).toBe(true);
  });

  it('rejects a time zone that does not have the shape of one', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Caffe bar Centar');

    for (const bad of ['europe/zagreb', 'CET', '+01:00', '', `Europe/${'x'.repeat(64)}`]) {
      await expect(
        serviceDb.execute(
          sql`update app.business_units set time_zone = ${bad} where id = ${created.id}`,
        ),
      ).rejects.toMatchObject({ code: '23514', constraint_name: 'business_units_time_zone_check' });
    }
    await serviceDb.execute(
      sql`update app.business_units set time_zone = 'UTC' where id = ${created.id}`,
    );
  });

  it('refuses to read a unit whose stored time zone no runtime knows', async () => {
    // The CHECK tests the shape only; which zones exist is the application's
    // knowledge. A value written around the application surfaces as a loud
    // failure on read, never as a unit with a silently wrong business day.
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Caffe bar Centar');
    await serviceDb.execute(
      sql`update app.business_units set time_zone = 'Europe/Atlantis' where id = ${created.id}`,
    );

    await expect(
      withExplicitTenant(userDb, ORG_TENANT_A, ORG_USER_A, (tx) =>
        findBusinessUnitById(tx, created.id),
      ),
    ).rejects.toThrow(/"Europe\/Atlantis" is not a known time zone/);
  });

  it('rejects a unit as its own parent, and a parent in another legal entity', async () => {
    const le1 = await legalEntity(asA, 'Hoteli d.o.o.', OIB_1);
    const le2 = await legalEntity(asA, 'Ugostiteljstvo d.o.o.', OIB_2);
    const hotel = await unit(asA, le1, 'Hotel Dunav');
    const elsewhere = await unit(asA, le2, 'Restoran Stari grad');

    await expect(
      serviceDb.execute(
        sql`update app.business_units set parent_unit_id = id where id = ${hotel.id}`,
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint_name: 'business_units_not_own_parent_check',
    });
    // The service checks this first; the foreign key is the database's own
    // guarantee, for a write that does not go through the service.
    await expect(
      serviceDb.execute(
        sql`update app.business_units set parent_unit_id = ${hotel.id} where id = ${elsewhere.id}`,
      ),
    ).rejects.toMatchObject({
      code: '23503',
      constraint_name: 'business_units_parent_in_legal_entity_fk',
    });
  });

  it('gives the application roles no DELETE', async () => {
    const le = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Caffe bar Centar');

    for (const db of [userDb, serviceDb]) {
      await expect(
        withExplicitTenant(db, ORG_TENANT_A, ORG_USER_A, (tx) =>
          tx.execute(sql`delete from app.business_units where id = ${created.id}`),
        ),
      ).rejects.toMatchObject({ code: '42501' });
    }
  });
});

describe('businessUnitLookup (the interface other modules call)', () => {
  const lookup = (as: typeof asA, id: Parameters<typeof businessUnitLookup.findBusinessUnit>[1]) =>
    as(() =>
      withExplicitTenant(userDb, as === asA ? ORG_TENANT_A : ORG_TENANT_B, ORG_USER_A, (tx) =>
        businessUnitLookup.findBusinessUnit(tx, id),
      ),
    );

  it('returns the unit with its legal entity, and reports an inactive one rather than hiding it', async () => {
    const le = await legalEntity(asA, 'Ugostiteljstvo d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Caffe bar Centar');

    expect(await lookup(asA, created.id)).toEqual({
      id: created.id,
      legalEntityId: le,
      name: 'Caffe bar Centar',
      isActive: true,
      // What a module needs to work out the unit's business day.
      businessDayStartHour: 0,
      timeZone: 'Europe/Zagreb',
    });

    const off = await asA(() => deactivateBusinessUnit(userDb, created.id));
    expect(isOk(off)).toBe(true);
    expect(await lookup(asA, created.id)).toMatchObject({ id: created.id, isActive: false });
  });

  it('finds nothing for an unknown id or a unit of another tenant', async () => {
    const le = await legalEntity(asA, 'Ugostiteljstvo d.o.o.', OIB_1);
    const created = await unit(asA, le, 'Caffe bar Centar');

    expect(await lookup(asA, unsafeBusinessUnitId(UNKNOWN_ID))).toBeNull();
    expect(await lookup(asB, created.id)).toBeNull();
  });
});
