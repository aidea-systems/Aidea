import {
  type LegalEntityId,
  isErr,
  isOk,
  parseOib,
  runWithTenantContext,
  unsafeBusinessUnitId,
  unsafeLegalEntityId,
} from '@bi/core';
import { type Database, withExplicitTenant } from '@bi/db';
import { createLegalEntity, legalEntityLookup } from '@bi/financial';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BUSINESS_UNIT_NAME_MAX_LENGTH,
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

async function unit(as: typeof asA, legalEntityId: LegalEntityId, name: string) {
  const result = await as(() => createBusinessUnit(userDb, deps, { legalEntityId, name }));
  if (!isOk(result)) throw new Error(`fixture business unit: ${JSON.stringify(result.error)}`);
  return result.value;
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
        metadata: { seats: 40 },
      }),
    );

    if (!isOk(result)) throw new Error(`unexpected err: ${JSON.stringify(result.error)}`);
    expect(result.value).toMatchObject({
      tenantId: ORG_TENANT_A,
      legalEntityId: le,
      name: 'Caffe bar Centar',
      isActive: true,
      deactivatedAt: null,
      metadata: { seats: 40 },
    });
  });

  it('reports an unknown legal entity as not found', async () => {
    const missing = unsafeLegalEntityId(UNKNOWN_ID);
    const result = await asA(() =>
      createBusinessUnit(userDb, deps, { legalEntityId: missing, name: 'Nowhere' }),
    );
    expect(isErr(result) && result.error).toEqual({
      kind: 'LegalEntityNotFound',
      legalEntityId: missing,
    });
  });

  it('reports a legal entity of another tenant as not found and inserts nothing', async () => {
    const foreign = await legalEntity(asB, 'Tuđa firma d.o.o.', OIB_1);

    const result = await asA(() =>
      createBusinessUnit(userDb, deps, { legalEntityId: foreign, name: 'Uljez' }),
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
      createBusinessUnit(userDb, deps, { legalEntityId: le, name: 'Zatvoreno' }),
    );
    expect(isErr(result) && result.error.kind).toBe('LegalEntityNotFound');
  });

  it('rejects a name already used in the tenant, ignoring case and across legal entities', async () => {
    const le1 = await legalEntity(asA, 'Prva d.o.o.', OIB_1);
    const le2 = await legalEntity(asA, 'Druga d.o.o.', OIB_2);
    await unit(asA, le1, 'Caffe bar Šetalište');

    const result = await asA(() =>
      createBusinessUnit(userDb, deps, { legalEntityId: le2, name: 'CAFFE BAR ŠETALIŠTE' }),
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
      createBusinessUnit(userDb, deps, { legalEntityId: le, name: 'Ljetna terasa' }),
    );
    expect(isErr(result) && result.error.kind).toBe('BusinessUnitNameAlreadyExists');
  });

  it('allows the same name in another tenant', async () => {
    const leA = await legalEntity(asA, 'A d.o.o.', OIB_1);
    const leB = await legalEntity(asB, 'B d.o.o.', OIB_1);
    await unit(asA, leA, 'Restoran Stari grad');

    const result = await asB(() =>
      createBusinessUnit(userDb, deps, { legalEntityId: leB, name: 'Restoran Stari grad' }),
    );
    expect(isOk(result)).toBe(true);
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
        asA(() => createBusinessUnit(userDb, deps, { legalEntityId: le, name })),
      ).rejects.toMatchObject({ code: '23514', constraint_name: 'business_units_name_check' });
    }
    // Exactly at the limit is accepted.
    const atLimit = await asA(() =>
      createBusinessUnit(userDb, deps, {
        legalEntityId: le,
        name: 'x'.repeat(BUSINESS_UNIT_NAME_MAX_LENGTH),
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
        sql`insert into app.business_units (tenant_id, legal_entity_id, name)
            values (${ORG_TENANT_A}, ${UNKNOWN_ID}, 'Bez firme')`,
      ),
    ).rejects.toMatchObject({ code: '23503', constraint_name: 'business_units_legal_entity_fk' });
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
