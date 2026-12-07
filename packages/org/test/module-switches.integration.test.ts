import {
  type BusinessUnitId,
  type LegalEntityId,
  isErr,
  isOk,
  parseOib,
  runWithTenantContext,
  unsafeBusinessUnitId,
} from '@bi/core';
import { type Database, withExplicitTenant } from '@bi/db';
import { createLegalEntity, legalEntityLookup } from '@bi/financial';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type Industry,
  type ModuleState,
  checkModuleAccess,
  createBusinessUnit,
  deactivateBusinessUnit,
  disableModule,
  enableModule,
  getModuleStates,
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
 * Module switches and presets against the real database, using the
 * fixture registry (catalog, till needs catalog, table-service needs
 * till). See "Module switch" and "Preset" in docs/modules/org.md.
 */

const OIB_1 = '18683136487';
const UNKNOWN_ID = unsafeBusinessUnitId('00000000-0000-0000-0000-000000099999');

const switchDeps = { modules: fixtureRegistry };
const createDeps = {
  legalEntities: legalEntityLookup,
  modules: fixtureRegistry,
  presets: fixturePresets,
};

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
  legalEntityOfA = undefined;
});

const asA = <T>(fn: () => Promise<T>): Promise<T> =>
  runWithTenantContext({ tenantId: ORG_TENANT_A, userId: ORG_USER_A, roles: [] }, fn);
const asB = <T>(fn: () => Promise<T>): Promise<T> =>
  runWithTenantContext({ tenantId: ORG_TENANT_B, userId: ORG_USER_B, roles: [] }, fn);

// Tenant A's one legal entity, created on first use in each test.
let legalEntityOfA: LegalEntityId | undefined;

async function legalEntityA(): Promise<LegalEntityId> {
  if (legalEntityOfA !== undefined) return legalEntityOfA;
  const oib = parseOib(OIB_1);
  if (!isOk(oib)) throw new Error('bad fixture OIB');
  const result = await asA(() =>
    createLegalEntity(userDb, { name: 'Firma d.o.o.', oib: oib.value }),
  );
  if (!isOk(result)) throw new Error(`fixture legal entity: ${JSON.stringify(result.error)}`);
  legalEntityOfA = result.value.id;
  return legalEntityOfA;
}

/**
 * A fresh unit in tenant A. Its industry decides the preset: in the
 * fixture list `hotel` switches nothing on, `cafe` catalog and till,
 * `restaurant` all three.
 */
async function unit(name: string, industry: Industry = 'hotel'): Promise<BusinessUnitId> {
  const le = await legalEntityA();
  const result = await asA(() =>
    createBusinessUnit(userDb, createDeps, { legalEntityId: le, name, industry }),
  );
  if (!isOk(result)) throw new Error(`fixture business unit: ${JSON.stringify(result.error)}`);
  return result.value.id;
}

const on = (states: readonly ModuleState[]) => states.filter((s) => s.enabled).map((s) => s.key);

async function switchRow(id: BusinessUnitId, moduleKey: string) {
  const rows = await superuserDb.execute(
    sql`select is_enabled, metadata, updated_at from app.business_unit_modules
        where business_unit_id = ${id} and module_key = ${moduleKey}`,
  );
  return rows[0];
}

async function enable(id: BusinessUnitId, moduleKey: string, reason?: string) {
  const result = await asA(() => enableModule(userDb, switchDeps, id, moduleKey, reason));
  if (!isOk(result)) throw new Error(`enable ${moduleKey}: ${JSON.stringify(result.error)}`);
  return result.value;
}

describe('getModuleStates', () => {
  it('reports always-on modules as on and switchable ones as off for a new unit', async () => {
    const id = await unit('Caffe bar Centar');

    const result = await asA(() => getModuleStates(userDb, switchDeps, id));

    if (!isOk(result)) throw new Error('unexpected err');
    expect(result.value).toEqual([
      { key: 'financial', alwaysOn: true, enabled: true, dependsOn: [] },
      { key: 'org', alwaysOn: true, enabled: true, dependsOn: ['financial'] },
      { key: 'catalog', alwaysOn: false, enabled: false, dependsOn: ['org'] },
      { key: 'till', alwaysOn: false, enabled: false, dependsOn: ['catalog', 'financial', 'org'] },
      { key: 'table-service', alwaysOn: false, enabled: false, dependsOn: ['till'] },
    ]);
  });

  it('reports an unknown unit as not found', async () => {
    const result = await asA(() => getModuleStates(userDb, switchDeps, UNKNOWN_ID));
    expect(isErr(result) && result.error.kind).toBe('BusinessUnitNotFound');
  });
});

describe('enableModule', () => {
  it('switches a module on and records who did it and why', async () => {
    const id = await unit('Caffe bar Centar');

    const states = await enable(id, 'catalog', 'opening next week');

    expect(on(states)).toEqual(['financial', 'org', 'catalog']);
    const row = await switchRow(id, 'catalog');
    expect(row?.is_enabled).toBe(true);
    expect(row?.metadata).toMatchObject({
      switch_history: [{ event: 'enable', reason: 'opening next week', by: ORG_USER_A }],
    });
  });

  it('refuses a module whose dependency is off, and names what is missing', async () => {
    const id = await unit('Caffe bar Centar');

    const till = await asA(() => enableModule(userDb, switchDeps, id, 'till'));
    expect(isErr(till) && till.error).toEqual({
      kind: 'DependenciesNotEnabled',
      moduleKey: 'till',
      missing: ['catalog'],
    });

    await enable(id, 'catalog');
    expect(on(await enable(id, 'till'))).toEqual(['financial', 'org', 'catalog', 'till']);
  });

  it('rejects an unregistered module, an always-on module, an inactive unit and an unknown unit', async () => {
    const id = await unit('Caffe bar Centar');

    const unknownModule = await asA(() => enableModule(userDb, switchDeps, id, 'inventory'));
    expect(isErr(unknownModule) && unknownModule.error.kind).toBe('UnknownModule');

    const alwaysOn = await asA(() => enableModule(userDb, switchDeps, id, 'org'));
    expect(isErr(alwaysOn) && alwaysOn.error.kind).toBe('ModuleAlwaysOn');

    await asA(() => deactivateBusinessUnit(userDb, id));
    const inactive = await asA(() => enableModule(userDb, switchDeps, id, 'catalog'));
    expect(isErr(inactive) && inactive.error.kind).toBe('BusinessUnitInactive');

    const unknownUnit = await asA(() => enableModule(userDb, switchDeps, UNKNOWN_ID, 'catalog'));
    expect(isErr(unknownUnit) && unknownUnit.error.kind).toBe('BusinessUnitNotFound');
  });

  it('is idempotent: repeating without a reason writes nothing, with a reason only adds history', async () => {
    const id = await unit('Caffe bar Centar');
    await enable(id, 'catalog', 'first');
    const before = await switchRow(id, 'catalog');

    await enable(id, 'catalog');
    const silent = await switchRow(id, 'catalog');
    expect(silent?.updated_at).toEqual(before?.updated_at);
    expect(silent?.metadata).toMatchObject({ switch_history: [{ reason: 'first' }] });

    await enable(id, 'catalog', 'second');
    const again = await switchRow(id, 'catalog');
    expect(again?.is_enabled).toBe(true);
    expect(again?.metadata).toMatchObject({
      switch_history: [{ reason: 'first' }, { reason: 'second' }],
    });
  });
});

describe('disableModule', () => {
  it('refuses while a dependent module is on, then switches off in reverse order', async () => {
    const id = await unit('Restoran Stari grad', 'restaurant');

    const tooEarly = await asA(() => disableModule(userDb, switchDeps, id, 'catalog'));
    expect(isErr(tooEarly) && tooEarly.error).toEqual({
      kind: 'DependentModulesEnabled',
      moduleKey: 'catalog',
      dependents: ['till'],
    });

    for (const moduleKey of ['table-service', 'till', 'catalog']) {
      const result = await asA(() => disableModule(userDb, switchDeps, id, moduleKey, 'closing'));
      expect(isOk(result), moduleKey).toBe(true);
    }
    const states = await asA(() => getModuleStates(userDb, switchDeps, id));
    expect(isOk(states) && on(states.value)).toEqual(['financial', 'org']);
  });

  it('keeps the row and its history when a module is switched off', async () => {
    const id = await unit('Caffe bar Centar');
    await enable(id, 'catalog', 'trial');

    const result = await asA(() => disableModule(userDb, switchDeps, id, 'catalog', 'trial over'));

    expect(isOk(result)).toBe(true);
    const row = await switchRow(id, 'catalog');
    expect(row?.is_enabled).toBe(false);
    expect(row?.metadata).toMatchObject({
      switch_history: [
        { event: 'enable', reason: 'trial' },
        { event: 'disable', reason: 'trial over', by: ORG_USER_A },
      ],
    });
  });

  it('creates no row when asked to switch off a module that was never on', async () => {
    const id = await unit('Caffe bar Centar');

    const result = await asA(() => disableModule(userDb, switchDeps, id, 'catalog'));

    expect(isOk(result)).toBe(true);
    expect(await switchRow(id, 'catalog')).toBeUndefined();
  });

  it('is allowed for an inactive unit', async () => {
    const id = await unit('Ljetna terasa', 'cafe');
    await asA(() => deactivateBusinessUnit(userDb, id));

    const result = await asA(() => disableModule(userDb, switchDeps, id, 'till'));
    expect(isOk(result) && on(result.value)).toEqual(['financial', 'org', 'catalog']);
  });

  it('rejects an unregistered module and an always-on module', async () => {
    const id = await unit('Caffe bar Centar');

    const unknownModule = await asA(() => disableModule(userDb, switchDeps, id, 'inventory'));
    expect(isErr(unknownModule) && unknownModule.error.kind).toBe('UnknownModule');
    const alwaysOn = await asA(() => disableModule(userDb, switchDeps, id, 'financial'));
    expect(isErr(alwaysOn) && alwaysOn.error.kind).toBe('ModuleAlwaysOn');
  });
});

describe('presets at creation', () => {
  it('switches the preset on, in dependency order, and records the preset as the reason', async () => {
    const id = await unit('Restoran Stari grad', 'restaurant');

    const states = await asA(() => getModuleStates(userDb, switchDeps, id));
    expect(isOk(states) && on(states.value)).toEqual([
      'financial',
      'org',
      'catalog',
      'till',
      'table-service',
    ]);
    const row = await switchRow(id, 'table-service');
    expect(row?.metadata).toMatchObject({
      switch_history: [{ event: 'enable', reason: 'preset:restaurant', by: ORG_USER_A }],
    });
  });

  it('switches nothing on for an industry whose preset is empty', async () => {
    const id = await unit('Hotel Dunav', 'hotel');

    const states = await asA(() => getModuleStates(userDb, switchDeps, id));
    expect(isOk(states) && on(states.value)).toEqual(['financial', 'org']);
    const rows = await superuserDb.execute(
      sql`select count(*)::int as n from app.business_unit_modules where business_unit_id = ${id}`,
    );
    expect(rows[0]?.n).toBe(0);
  });

  it('throws, and creates nothing, when the preset list has none for the industry', async () => {
    const le = await legalEntityA();
    // A list that would not have passed validatePresets at startup.
    const broken = { ...createDeps, presets: fixturePresets.filter((p) => p.key !== 'nightclub') };

    await expect(
      asA(() =>
        createBusinessUnit(userDb, broken, {
          legalEntityId: le,
          name: 'Noćni klub Aurora',
          industry: 'nightclub',
        }),
      ),
    ).rejects.toThrow(/no preset for industry "nightclub"/);

    const rows = await superuserDb.execute(
      sql`select count(*)::int as n from app.business_units where tenant_id = ${ORG_TENANT_A}`,
    );
    expect(rows[0]?.n).toBe(0);
  });

  it('creates the unit and its switches together or not at all', async () => {
    await unit('Restoran Stari grad', 'restaurant');
    const le = await legalEntityA();

    // Same name again: the insert fails, so no switches may be left behind.
    const result = await asA(() =>
      createBusinessUnit(userDb, createDeps, {
        legalEntityId: le,
        name: 'Restoran Stari grad',
        industry: 'cafe',
      }),
    );

    expect(isErr(result) && result.error.kind).toBe('BusinessUnitNameAlreadyExists');
    const rows = await superuserDb.execute(
      sql`select count(*)::int as n from app.business_unit_modules where tenant_id = ${ORG_TENANT_A}`,
    );
    expect(rows[0]?.n).toBe(3);
  });
});

describe('checkModuleAccess', () => {
  const check = (as: { tenant: string; user: string }, id: BusinessUnitId, moduleKey: string) =>
    withExplicitTenant(userDb, as.tenant, as.user, (tx) =>
      checkModuleAccess(tx, switchDeps, id, moduleKey),
    );
  const A = { tenant: ORG_TENANT_A, user: ORG_USER_A };
  const B = { tenant: ORG_TENANT_B, user: ORG_USER_B };

  it('passes for a module that is on and returns the business unit', async () => {
    const id = await unit('Caffe bar Centar', 'cafe');
    const result = await check(A, id, 'till');
    expect(isOk(result) && result.value).toMatchObject({ id, name: 'Caffe bar Centar' });
  });

  it('refuses a module that is off, whether never switched or switched off', async () => {
    const id = await unit('Caffe bar Centar', 'cafe');

    const never = await check(A, id, 'table-service');
    expect(isErr(never) && never.error).toEqual({
      kind: 'ModuleNotEnabled',
      id,
      moduleKey: 'table-service',
    });

    await asA(() => disableModule(userDb, switchDeps, id, 'till'));
    const switchedOff = await check(A, id, 'till');
    expect(isErr(switchedOff) && switchedOff.error.kind).toBe('ModuleNotEnabled');
  });

  it('always passes for an always-on module, and for an inactive unit whose module is on', async () => {
    const id = await unit('Ljetna terasa', 'cafe');
    expect(isOk(await check(A, id, 'org'))).toBe(true);

    await asA(() => deactivateBusinessUnit(userDb, id));
    expect(isOk(await check(A, id, 'till'))).toBe(true);
  });

  it('reports a unit of another tenant as not found', async () => {
    const id = await unit('Caffe bar Centar', 'cafe');
    const result = await check(B, id, 'till');
    expect(isErr(result) && result.error.kind).toBe('BusinessUnitNotFound');
  });

  it('throws for a module key that is not registered', async () => {
    const id = await unit('Caffe bar Centar');
    await expect(check(A, id, 'inventory')).rejects.toThrow(/not a registered module/);
  });
});

describe('tenant isolation (RLS)', () => {
  it('hides switches from another tenant and refuses its changes', async () => {
    const id = await unit('Caffe bar Centar', 'cafe');

    const states = await asB(() => getModuleStates(userDb, switchDeps, id));
    expect(isErr(states) && states.error.kind).toBe('BusinessUnitNotFound');
    const enableAttempt = await asB(() => enableModule(userDb, switchDeps, id, 'table-service'));
    expect(isErr(enableAttempt) && enableAttempt.error.kind).toBe('BusinessUnitNotFound');
    const disableAttempt = await asB(() => disableModule(userDb, switchDeps, id, 'till'));
    expect(isErr(disableAttempt) && disableAttempt.error.kind).toBe('BusinessUnitNotFound');

    const visibleToB = await withExplicitTenant(userDb, ORG_TENANT_B, ORG_USER_B, (tx) =>
      tx.execute(sql`select module_key from app.business_unit_modules`),
    );
    expect(visibleToB).toHaveLength(0);

    const stillOn = await asA(() => getModuleStates(userDb, switchDeps, id));
    expect(isOk(stillOn) && on(stillOn.value)).toEqual(['financial', 'org', 'catalog', 'till']);
  });
});

describe('concurrent changes to one unit', () => {
  it('never leaves a module on while its dependency is off', async () => {
    // Race "switch catalog off" against "switch till on" on units where
    // catalog is on and till is off. Either order is valid on its own:
    //   disable first -> enable must fail (catalog is off);
    //   enable first  -> disable must fail (till depends on catalog).
    // Without the row lock both can pass their checks and both commit.
    for (let round = 0; round < 8; round++) {
      const id = await unit(`Bar ${round}`);
      await enable(id, 'catalog');

      const [disabled, enabled] = await Promise.all([
        asA(() => disableModule(userDb, switchDeps, id, 'catalog')),
        asA(() => enableModule(userDb, switchDeps, id, 'till')),
      ]);

      expect(isOk(disabled) !== isOk(enabled), `round ${round}: exactly one must win`).toBe(true);
      const states = await asA(() => getModuleStates(userDb, switchDeps, id));
      if (!isOk(states)) throw new Error('unexpected err');
      const enabledNow = on(states.value);
      if (enabledNow.includes('till')) {
        expect(enabledNow, `round ${round}`).toContain('catalog');
      }
    }
  });
});

describe('database invariants', () => {
  it('rejects a malformed module key and a second row for the same unit and module', async () => {
    const id = await unit('Caffe bar Centar');
    const insert = (moduleKey: string) =>
      serviceDb.execute(
        sql`insert into app.business_unit_modules (tenant_id, business_unit_id, module_key, is_enabled)
            values (${ORG_TENANT_A}, ${id}, ${moduleKey}, true)`,
      );

    for (const moduleKey of ['Till', 'table_service', '']) {
      await expect(insert(moduleKey)).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'business_unit_modules_module_key_format_check',
      });
    }

    await insert('till');
    await expect(insert('till')).rejects.toMatchObject({
      code: '23505',
      constraint_name: 'business_unit_modules_unit_module_unique',
    });
  });

  it('rejects a business unit that does not exist, and gives the application roles no DELETE', async () => {
    await expect(
      serviceDb.execute(
        sql`insert into app.business_unit_modules (tenant_id, business_unit_id, module_key, is_enabled)
            values (${ORG_TENANT_A}, ${UNKNOWN_ID}, 'till', true)`,
      ),
    ).rejects.toMatchObject({
      code: '23503',
      constraint_name: 'business_unit_modules_business_unit_fk',
    });

    const id = await unit('Caffe bar Centar', 'cafe');
    for (const db of [userDb, serviceDb]) {
      await expect(
        withExplicitTenant(db, ORG_TENANT_A, ORG_USER_A, (tx) =>
          tx.execute(sql`delete from app.business_unit_modules where business_unit_id = ${id}`),
        ),
      ).rejects.toMatchObject({ code: '42501' });
    }
  });
});
