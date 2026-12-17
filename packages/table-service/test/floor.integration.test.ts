import { randomUUID } from 'node:crypto';
import { type DiningAreaId, type DiningTableId, isOk } from '@bi/core';
import { createModuleRegistry } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { legalEntityLookup } from '@bi/financial';
import { INDUSTRIES, businessUnitLookup, createBusinessUnit } from '@bi/org';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addToTab,
  createDiningArea,
  createDiningTable,
  deactivateDiningArea,
  deactivateDiningTable,
  findDiningAreaById,
  findDiningTableById,
  listDiningAreas,
  listDiningTables,
  parseTablePosition,
  payTab,
  reactivateDiningArea,
  reactivateDiningTable,
  readFloor,
  updateDiningArea,
  updateDiningTable,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import { cleanupTableServiceTestData, ensureTestTenants } from './helpers/test-tenants.js';
import {
  type TestClock,
  UNKNOWN_ID,
  type Venue,
  asA,
  asB,
  must,
  tableServiceDeps,
  testClock,
  venue,
} from './helpers/venue.js';

/**
 * A venue's areas and tables (docs/modules/table-service.md,
 * "DiningArea" and "DiningTable"), and tenant isolation for all four
 * tables of the module.
 */

let userDb: Database;
let superuserDb: Database;
let clock: TestClock;
let v: Venue;

beforeAll(async () => {
  const clients = getTestDbClients();
  userDb = clients.userDb;
  superuserDb = clients.superuserDb;
  await ensureTestTenants(clients.serviceDb);
});

beforeEach(async () => {
  await cleanupTableServiceTestData(superuserDb);
  clock = testClock('2026-12-09T10:00:00Z');
  v = await venue(userDb, clock);
});

afterAll(async () => {
  await cleanupTableServiceTestData(superuserDb);
});

const deps = () => tableServiceDeps(clock);
const read = <T>(fn: (tx: Parameters<Parameters<typeof withTenantTx>[1]>[0]) => Promise<T>) =>
  asA(() => withTenantTx(userDb, fn));

const area = (name: string) =>
  asA(() => createDiningArea(userDb, deps(), { businessUnitId: v.cafe, name }));
const table = (diningAreaId: DiningAreaId, label: string, seats = 2) =>
  asA(() =>
    createDiningTable(userDb, deps(), { businessUnitId: v.cafe, diningAreaId, label, seats }),
  );

describe('areas and tables', () => {
  it('creates them, lists them and changes them', async () => {
    const garden = must('area', await area('Vrt'));
    expect(garden).toMatchObject({
      name: 'Vrt',
      sortOrder: 0,
      isActive: true,
      businessUnitId: v.cafe,
    });

    const created = must('table', await table(garden.id, 'V1', 8));
    expect(created).toMatchObject({
      label: 'V1',
      seats: 8,
      diningAreaId: garden.id,
      isActive: true,
    });

    const areas = await read((tx) => listDiningAreas(tx, v.cafe, {}, null, 50));
    expect(areas.diningAreas.map((a) => a.name)).toEqual(['Terasa', 'Unutra', 'Vrt']);
    const inGarden = await read((tx) =>
      listDiningTables(tx, v.cafe, { diningAreaId: garden.id }, null, 50),
    );
    expect(inGarden.diningTables.map((t) => t.label)).toEqual(['V1']);

    const renamed = await asA(() =>
      updateDiningArea(userDb, deps(), v.cafe, garden.id, { name: 'Vrt iza', sortOrder: 5 }),
    );
    expect(isOk(renamed) && [renamed.value.name, renamed.value.sortOrder]).toEqual(['Vrt iza', 5]);

    const moved = await asA(() =>
      updateDiningTable(userDb, deps(), v.cafe, created.id, {
        diningAreaId: v.terrace,
        label: 'T9',
        seats: 4,
      }),
    );
    expect(isOk(moved) && moved.value).toMatchObject({
      diningAreaId: v.terrace,
      label: 'T9',
      seats: 4,
    });
    // An empty change returns the table as it is.
    const same = await asA(() => updateDiningTable(userDb, deps(), v.cafe, created.id, {}));
    expect(isOk(same) && same.value.updatedAt).toEqual(isOk(moved) && moved.value.updatedAt);
  });

  it('keeps names and labels to one each per venue, and tables in areas that exist', async () => {
    expect(await area('unutra')).toEqual({
      kind: 'err',
      error: { kind: 'DiningAreaNameAlreadyExists', name: 'unutra' },
    });
    expect(await table(v.terrace, 't1')).toEqual({
      kind: 'err',
      error: { kind: 'DiningTableLabelAlreadyExists', label: 't1' },
    });
    expect(await table(UNKNOWN_ID as DiningAreaId, '9')).toMatchObject({
      error: { kind: 'DiningAreaNotFound' },
    });
    expect(
      await asA(() => updateDiningTable(userDb, deps(), v.cafe, v.table1, { label: '2' })),
    ).toEqual({ kind: 'err', error: { kind: 'DiningTableLabelAlreadyExists', label: '2' } });
    expect(
      await asA(() =>
        updateDiningTable(userDb, deps(), v.cafe, UNKNOWN_ID as DiningTableId, { seats: 2 }),
      ),
    ).toMatchObject({ error: { kind: 'DiningTableNotFound' } });

    // What the database holds without the services.
    const insert = (label: string, seats: number) =>
      asA(() =>
        withTenantTx(userDb, (tx) =>
          tx.execute(sql`
            insert into app.dining_tables (tenant_id, business_unit_id, dining_area_id, label, seats)
            select tenant_id, business_unit_id, id, ${label}, ${seats}
            from app.dining_areas where id = ${v.inside}`),
        ),
      );
    await expect(insert('X', 0)).rejects.toMatchObject({
      constraint_name: 'dining_tables_seats_check',
    });
    await expect(insert(' X', 2)).rejects.toMatchObject({
      constraint_name: 'dining_tables_label_check',
    });
  });

  it('takes an area out of use only when no active table stands in it', async () => {
    expect(await asA(() => deactivateDiningArea(userDb, deps(), v.cafe, v.terrace))).toEqual({
      kind: 'err',
      error: { kind: 'DiningAreaHasActiveTables', id: v.terrace, activeTables: 1 },
    });

    must('table off', await asA(() => deactivateDiningTable(userDb, deps(), v.cafe, v.tableT1)));
    clock.now = new Date('2026-12-09T11:00:00Z');
    const closed = must(
      'area off',
      await asA(() => deactivateDiningArea(userDb, deps(), v.cafe, v.terrace, 'Zima')),
    );
    expect(closed.isActive).toBe(false);
    expect(closed.metadata).toEqual({
      lifecycle_history: [
        { event: 'deactivate', reason: 'Zima', occurredAt: '2026-12-09T11:00:00.000Z' },
      ],
    });
    // Idempotent: a repeat without a reason changes nothing.
    const again = must(
      'area off again',
      await asA(() => deactivateDiningArea(userDb, deps(), v.cafe, v.terrace)),
    );
    expect(again.updatedAt).toEqual(closed.updatedAt);

    // Nothing is put into a closed area, new or returning.
    expect(await table(v.terrace, 'T2')).toEqual({
      kind: 'err',
      error: { kind: 'DiningAreaInactive', id: v.terrace },
    });
    expect(
      await asA(() =>
        updateDiningTable(userDb, deps(), v.cafe, v.table1, { diningAreaId: v.terrace }),
      ),
    ).toEqual({ kind: 'err', error: { kind: 'DiningAreaInactive', id: v.terrace } });
    expect(await asA(() => reactivateDiningTable(userDb, deps(), v.cafe, v.tableT1))).toEqual({
      kind: 'err',
      error: { kind: 'DiningAreaInactive', id: v.terrace },
    });
    expect(
      await asA(() => updateDiningArea(userDb, deps(), v.cafe, v.terrace, { name: 'X' })),
    ).toEqual({ kind: 'err', error: { kind: 'CannotUpdateInactiveDiningArea', id: v.terrace } });

    // The floor shows what is in use.
    const floor = await read((tx) => readFloor(tx, deps(), v.cafe));
    expect(floor.areas.map((a) => a.area.name)).toEqual(['Unutra']);

    must('area on', await asA(() => reactivateDiningArea(userDb, deps(), v.cafe, v.terrace)));
    const back = must(
      'table on',
      await asA(() => reactivateDiningTable(userDb, deps(), v.cafe, v.tableT1)),
    );
    expect(back.isActive).toBe(true);
  });

  it('takes a table out of use only when nobody is sitting at it', async () => {
    const put = await asA(() =>
      addToTab(userDb, deps(), {
        businessUnitId: v.cafe,
        staffSessionToken: v.token,
        diningTableId: v.table1,
        clientRequestId: randomUUID(),
        lines: [{ articleId: v.beer, quantity: 1 }],
      }),
    );
    if (!isOk(put)) throw new Error('fixture: round');

    expect(await asA(() => deactivateDiningTable(userDb, deps(), v.cafe, v.table1))).toEqual({
      kind: 'err',
      error: { kind: 'DiningTableHasOpenTab', id: v.table1, tabId: put.value.tab.id },
    });

    must(
      'payment',
      await asA(() =>
        payTab(userDb, deps(), {
          businessUnitId: v.cafe,
          staffSessionToken: v.token,
          tabId: put.value.tab.id,
          version: put.value.tab.version,
          tillRegisterId: v.tillRegisterId,
          paymentMethod: 'cash',
          clientRequestId: randomUUID(),
        }),
      ),
    );
    const off = must(
      'table off',
      await asA(() => deactivateDiningTable(userDb, deps(), v.cafe, v.table1)),
    );
    expect(off.isActive).toBe(false);
    expect(off.deactivatedAt).not.toBeNull();
  });
});

describe('a table on a floor plan', () => {
  const at = (x: number, y: number) => must('position', parseTablePosition({ x, y }));

  it('is square and not placed until someone says otherwise', async () => {
    const created = must('table', await table(v.inside, 'P1', 4));
    expect([created.shape, created.position]).toEqual(['square', null]);

    const floor = await read((tx) => readFloor(tx, deps(), v.cafe));
    const onFloor = floor.areas.flatMap((a) => a.tables).find((t) => t.table.id === created.id);
    expect(onFloor?.table.position).toBeNull();
  });

  it('is created with a shape and a place, moved, reshaped and taken off the plan', async () => {
    const created = must(
      'table',
      await asA(() =>
        createDiningTable(userDb, deps(), {
          businessUnitId: v.cafe,
          diningAreaId: v.inside,
          label: 'P2',
          seats: 6,
          shape: 'round',
          position: at(25, 80),
        }),
      ),
    );
    expect([created.shape, created.position]).toEqual(['round', { x: 25, y: 80 }]);

    // The floor a screen draws carries both.
    const floor = await read((tx) => readFloor(tx, deps(), v.cafe));
    const onFloor = floor.areas.flatMap((a) => a.tables).find((t) => t.table.id === created.id);
    expect([onFloor?.table.shape, onFloor?.table.position]).toEqual(['round', { x: 25, y: 80 }]);

    // The corners of the plan are on it.
    const moved = must(
      'moved',
      await asA(() =>
        updateDiningTable(userDb, deps(), v.cafe, created.id, { position: at(0, 100) }),
      ),
    );
    expect([moved.shape, moved.position, moved.label]).toEqual(['round', { x: 0, y: 100 }, 'P2']);

    // A change of something else leaves the place alone.
    const reshaped = must(
      'reshaped',
      await asA(() => updateDiningTable(userDb, deps(), v.cafe, created.id, { shape: 'rect' })),
    );
    expect([reshaped.shape, reshaped.position]).toEqual(['rect', { x: 0, y: 100 }]);

    const offPlan = must(
      'off the plan',
      await asA(() => updateDiningTable(userDb, deps(), v.cafe, created.id, { position: null })),
    );
    expect([offPlan.shape, offPlan.position]).toEqual(['rect', null]);
  });

  it('has no place off the plan, and no half a place', async () => {
    for (const [x, y, field] of [
      [-1, 50, 'x'],
      [50, 101, 'y'],
      [12.5, 50, 'x'],
      [50, Number.NaN, 'y'],
    ] as const) {
      expect(parseTablePosition({ x, y })).toEqual({
        kind: 'err',
        error: { kind: 'InvalidTablePosition', field },
      });
    }

    // Written around the application, the database refuses the same.
    const write = (set: ReturnType<typeof sql>) =>
      superuserDb.execute(sql`update app.dining_tables set ${set} where id = ${v.table1}`);
    await expect(write(sql`plan_x = 101, plan_y = 50`)).rejects.toMatchObject({
      constraint_name: 'dining_tables_plan_position_check',
    });
    await expect(write(sql`plan_x = 50, plan_y = null`)).rejects.toMatchObject({
      constraint_name: 'dining_tables_plan_position_check',
    });
    await expect(write(sql`shape = 'oval'`)).rejects.toMatchObject({
      constraint_name: 'dining_tables_shape_check',
    });
  });
});

describe('what belongs to whom', () => {
  it('shows another tenant none of the four tables', async () => {
    const put = await asA(() =>
      addToTab(userDb, deps(), {
        businessUnitId: v.cafe,
        staffSessionToken: v.token,
        diningTableId: v.table1,
        clientRequestId: randomUUID(),
        lines: [{ articleId: v.beer, quantity: 1 }],
      }),
    );
    expect(isOk(put)).toBe(true);

    const count = (as: typeof asA, name: string) =>
      as(() =>
        withTenantTx(userDb, async (tx) => {
          const rows = await tx.execute(sql.raw(`select count(*)::int as n from app.${name}`));
          return (rows[0] as { n: number }).n;
        }),
      );
    for (const name of ['dining_areas', 'dining_tables', 'tabs', 'tab_lines']) {
      expect(await count(asA, name), `${name} as its own tenant`).toBeGreaterThan(0);
      expect(await count(asB, name), `${name} as another tenant`).toBe(0);
    }

    // And through the services: not found, nothing created.
    expect(
      await asB(() => withTenantTx(userDb, (tx) => findDiningTableById(tx, v.cafe, v.table1))),
    ).toBeNull();
    expect(
      await asB(() => createDiningArea(userDb, deps(), { businessUnitId: v.cafe, name: 'Tuđe' })),
    ).toMatchObject({ error: { kind: 'BusinessUnitNotFound' } });
    expect(
      await asB(() =>
        addToTab(userDb, deps(), {
          businessUnitId: v.cafe,
          staffSessionToken: v.token,
          diningTableId: v.table1,
          clientRequestId: randomUUID(),
          lines: [{ articleId: v.beer, quantity: 1 }],
        }),
      ),
    ).toEqual({ kind: 'err', error: { kind: 'StaffSessionNotValid' } });
  });

  it('finds a table and an area only in their own venue', async () => {
    const registry = createModuleRegistry([]);
    const second = must(
      'second venue',
      await asA(() =>
        createBusinessUnit(
          userDb,
          {
            legalEntities: legalEntityLookup,
            modules: registry,
            presets: INDUSTRIES.map((key) => ({ key, name: key, modules: [] })),
          },
          { legalEntityId: v.company, name: 'Lobby bar', industry: 'cafe' },
        ),
      ),
    ).id;

    expect(await read((tx) => findDiningTableById(tx, second, v.table1))).toBeNull();
    expect(await read((tx) => findDiningAreaById(tx, second, v.inside))).toBeNull();
    // A table cannot be put into another venue's area.
    expect(
      await asA(() =>
        createDiningTable(
          userDb,
          { businessUnits: businessUnitLookup },
          { businessUnitId: second, diningAreaId: v.inside, label: '1', seats: 2 },
        ),
      ),
    ).toMatchObject({ error: { kind: 'DiningAreaNotFound' } });
    // The same label is free in another venue.
    const own = must(
      'area',
      await asA(() =>
        createDiningArea(
          userDb,
          { businessUnits: businessUnitLookup },
          { businessUnitId: second, name: 'Unutra' },
        ),
      ),
    );
    expect(
      isOk(
        await asA(() =>
          createDiningTable(
            userDb,
            { businessUnits: businessUnitLookup },
            { businessUnitId: second, diningAreaId: own.id, label: '1', seats: 2 },
          ),
        ),
      ),
    ).toBe(true);
    expect((await read((tx) => readFloor(tx, deps(), second))).areas).toHaveLength(1);
  });
});
