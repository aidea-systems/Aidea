import { randomUUID } from 'node:crypto';
import { type Database, tenants, userTenantAccess } from '@bi/db';
import type { FiscalizationPort } from '@bi/till';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

/**
 * Table service through HTTP, on the real module registry and the real
 * presets: laying out a venue's tables, serving one through an evening
 * and taking its payment. Every fixture is built through the API, the
 * way a client would.
 *
 * The rules themselves are tested in packages/table-service; this file
 * is about the routes: the guard, validation, status codes and what is
 * sent back.
 */

const TENANT_A = '00000000-0000-0000-0000-00000000be01';
const TENANT_B = '00000000-0000-0000-0000-00000000be02';
const USER_A = '00000000-0000-0000-0000-0000000be0a1';
const USER_B = '00000000-0000-0000-0000-0000000be0a2';

const OIB_COMPANY = '18683136487';
const OIB_WAITER = '34567890125';
const MISSING_UUID = '00000000-0000-0000-0000-0000000000aa';
const PIN = '4821';

// 19:00 in Zagreb on 9 December 2026. The app's clock is this, fixed.
const NOW = new Date('2026-12-09T18:00:00.000Z');

let app: FastifyInstance;
/** The same app with a fiscalization that cannot be reached. */
let appOffline: FastifyInstance;
let serviceDb: Database;
let superuserDb: Database;
let tokenA: string;
let tokenB: string;

type Json = Record<string, unknown>;
type Answer = { status: number; body: Json };

/** What `beforeEach` builds: a cafe ready to sell, with a waiter logged in and a shift open. */
let cafe: string;
let hotel: string;
let espresso: string;
let beer: string;
let registerId: string;
let shiftId: string;
let session: string;

async function cleanupTestData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    for (const table of [
      'tab_lines',
      'tabs',
      'dining_tables',
      'dining_areas',
      'receipt_taxes',
      'receipt_lines',
      'receipts',
      'till_cash_movements',
      'till_shifts',
      'till_register_years',
      'till_registers',
      'till_settings',
      'transaction_legs',
      'transactions',
      'articles',
      'article_groups',
      'staff_sessions',
      'staff_business_units',
      'staff_members',
      'business_unit_modules',
      'business_units',
      'cash_registers',
      'business_premises',
      'tax_classes',
      'accounts',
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
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  token: string,
  url: string,
  payload?: Json,
  options: { staffSession?: string | null; on?: FastifyInstance } = {},
): Promise<Answer> {
  // Writes at a table carry the waiter's session unless a test takes it away.
  const staffSession = options.staffSession === undefined ? session : options.staffSession;
  const res = await (options.on ?? app).inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${token}`,
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      ...(staffSession === null || staffSession === undefined
        ? {}
        : { 'x-staff-session': staffSession }),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  return { status: res.statusCode, body: res.body === '' ? {} : (res.json() as Json) };
}

async function created(url: string, payload: Json): Promise<Json> {
  const res = await call('POST', tokenA, url, payload);
  if (res.status !== 201) {
    throw new Error(`fixture POST ${url} answered ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

const tables = (unitId: string, rest: string) =>
  `/v1/business-units/${unitId}/table-service/${rest}`;
const till = (unitId: string, rest: string) => `/v1/business-units/${unitId}/till/${rest}`;

/** An area with one table in it; returns the table's id. */
async function layTable(label = '5', areaName = 'Terasa'): Promise<string> {
  const area = await created(tables(cafe, 'areas'), { name: areaName });
  const table = await created(tables(cafe, 'tables'), { diningAreaId: area.id, label, seats: 4 });
  return String(table.id);
}

const round = (lines: [string, number][], overrides: Json = {}): Json => ({
  clientRequestId: randomUUID(),
  lines: lines.map(([articleId, quantity]) => ({ articleId, quantity })),
  ...overrides,
});

const payment = (version: unknown, overrides: Json = {}): Json => ({
  version,
  tillRegisterId: registerId,
  paymentMethod: 'cash',
  clientRequestId: randomUUID(),
  ...overrides,
});

const tabOf = (answer: Answer) => answer.body.tab as Json;

beforeAll(async () => {
  ({ app, serviceDb, superuserDb } = await buildTestApp({ clock: () => NOW }));
  const unreachable: FiscalizationPort = {
    mode: 'simulated',
    async fiscalize() {
      return { kind: 'unavailable', zki: null, message: 'no connection' };
    },
  };
  ({ app: appOffline } = await buildTestApp({ clock: () => NOW, fiscalization: unreachable }));

  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'Table Service API Test Tenant A' },
      { id: TENANT_B, name: 'Table Service API Test Tenant B' },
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
  await appOffline.ready();
  tokenA = await signTestJwt(USER_A);
  tokenB = await signTestJwt(USER_B);
});

afterAll(async () => {
  await cleanupTestData(superuserDb);
  await app.close();
  await appOffline.close();
});

beforeEach(async () => {
  await cleanupTestData(superuserDb);
  session = '';
  const legalEntityId = String(
    (await created('/v1/legal-entities', { name: 'Tables API Co', oib: OIB_COMPANY })).id,
  );
  const account = async (code: string, accountType: string) =>
    String(
      (await created('/v1/accounts', { legalEntityId, code, name: `Account ${code}`, accountType }))
        .id,
    );
  const cash = await account('1000', 'asset');
  const card = await account('1200', 'asset');
  const revenue = await account('7500', 'revenue');
  const vat = await account('2400', 'liability');
  const consumptionTax = await account('2410', 'liability');
  const drinksTax = String(
    (
      await created('/v1/tax-classes', {
        legalEntityId,
        name: 'Piće',
        vatRateBp: 2500,
        consumptionTaxRateBp: 300,
      })
    ).id,
  );
  // A cafe's preset switches on the catalog, the till and table
  // service; a hotel's has no table service in it.
  cafe = String(
    (await created('/v1/business-units', { legalEntityId, name: 'Caffe bar', industry: 'cafe' }))
      .id,
  );
  hotel = String(
    (await created('/v1/business-units', { legalEntityId, name: 'Hotel', industry: 'hotel' })).id,
  );
  const premises = await created('/v1/business-premises', {
    legalEntityId,
    code: 'POSL1',
    name: 'Caffe bar',
    address: { street: 'Trg 1', postalCode: '10000', city: 'Zagreb', country: 'HR' },
  });
  const cashRegister = await created('/v1/cash-registers', {
    businessPremisesId: premises.id,
    code: '1',
    name: 'Šank',
    currency: 'EUR',
    linkedAccountId: cash,
  });
  const group = await created(`/v1/business-units/${cafe}/catalog/article-groups`, {
    name: 'Pića',
  });
  const article = async (name: string, amount: number) =>
    String(
      (
        await created(`/v1/business-units/${cafe}/catalog/articles`, {
          articleGroupId: group.id,
          name,
          price: { amount, currency: 'EUR' },
          taxClassId: drinksTax,
        })
      ).id,
    );
  espresso = await article('Espresso', 180);
  beer = await article('Pivo', 350);

  const settings = await call('PUT', tokenA, till(cafe, 'settings'), {
    revenueAccountId: revenue,
    vatAccountId: vat,
    consumptionTaxAccountId: consumptionTax,
    cardReceivablesAccountId: card,
  });
  if (settings.status !== 200)
    throw new Error(`fixture settings: ${JSON.stringify(settings.body)}`);
  registerId = String(
    (await created(till(cafe, 'registers'), { cashRegisterId: cashRegister.id })).id,
  );
  const waiter = await created('/v1/staff', {
    name: 'Ana',
    pin: PIN,
    oib: OIB_WAITER,
    businessUnitIds: [cafe],
  });
  session = String(
    (await created(`/v1/business-units/${cafe}/staff/${waiter.id}/sessions`, { pin: PIN })).token,
  );
  shiftId = String(
    (await created(till(cafe, `registers/${registerId}/shifts`), { openingFloat: 5000 })).id,
  );
});

describe('table service behind its switch', () => {
  it('answers only for a venue that has it on, and only to its own tenant', async () => {
    expect((await call('GET', tokenA, tables(cafe, 'floor'))).body).toEqual({ areas: [] });

    const off = await call('GET', tokenA, tables(hotel, 'floor'));
    expect([off.status, off.body.error, off.body.moduleKey]).toEqual([
      403,
      'module_not_enabled',
      'table-service',
    ]);
    expect((await call('GET', tokenA, tables(MISSING_UUID, 'floor'))).status).toBe(404);
    expect((await call('GET', tokenB, tables(cafe, 'floor'))).status).toBe(404);
  });

  it('keeps tables and tabs while switched off, and the till selling', async () => {
    const table = await layTable();
    const put = await call(
      'POST',
      tokenA,
      tables(cafe, `tables/${table}/tab/lines`),
      round([[beer, 2]]),
    );
    expect(put.status).toBe(201);

    const switchUrl = (action: string) =>
      `/v1/business-units/${cafe}/modules/table-service/${action}`;
    expect((await call('POST', tokenA, switchUrl('disable'), {})).status).toBe(200);

    for (const [method, url, body] of [
      ['GET', tables(cafe, 'floor'), undefined],
      ['GET', tables(cafe, `tables/${table}/tab`), undefined],
      ['POST', tables(cafe, `tables/${table}/tab/lines`), round([[beer, 1]])],
      ['POST', tables(cafe, `tabs/${tabOf(put).id}/pay`), payment(1)],
    ] as const) {
      const refused = await call(method, tokenA, url, body);
      expect([refused.status, refused.body.error], `${method} ${url}`).toEqual([
        403,
        'module_not_enabled',
      ]);
    }
    // A sale over the counter is not table service's to stop.
    const sale = await call('POST', tokenA, till(cafe, 'receipts'), {
      tillRegisterId: registerId,
      paymentMethod: 'cash',
      clientRequestId: randomUUID(),
      lines: [{ articleId: espresso, quantity: 1 }],
    });
    expect(sale.status).toBe(201);

    expect((await call('POST', tokenA, switchUrl('enable'), {})).status).toBe(200);
    const back = await call('GET', tokenA, tables(cafe, `tables/${table}/tab`));
    expect(tabOf(back)).toMatchObject({ id: tabOf(put).id, status: 'open', pieces: 2 });
  });
});

describe('laying out the floor', () => {
  it('creates areas and tables, lists them and shows them on the floor', async () => {
    const inside = await created(tables(cafe, 'areas'), { name: '  Unutra ', sortOrder: 1 });
    expect(inside).toMatchObject({ name: 'Unutra', sortOrder: 1, isActive: true });
    const terrace = await created(tables(cafe, 'areas'), { name: 'Terasa', sortOrder: 2 });
    await created(tables(cafe, 'tables'), { diningAreaId: inside.id, label: '2', seats: 2 });
    const one = await created(tables(cafe, 'tables'), {
      diningAreaId: inside.id,
      label: '1',
      seats: 4,
    });
    await created(tables(cafe, 'tables'), { diningAreaId: terrace.id, label: 'T1', seats: 6 });

    const areas = await call('GET', tokenA, tables(cafe, 'areas'));
    expect((areas.body.diningAreas as Json[]).map((a) => a.name)).toEqual(['Terasa', 'Unutra']);
    const inInside = await call('GET', tokenA, tables(cafe, `tables?diningAreaId=${inside.id}`));
    expect((inInside.body.diningTables as Json[]).map((t) => t.label)).toEqual(['1', '2']);
    expect(inInside.body.nextCursor).toBeNull();

    const floor = await call('GET', tokenA, tables(cafe, 'floor'));
    expect(floor.status).toBe(200);
    expect(floor.body.areas).toEqual([
      {
        id: inside.id,
        name: 'Unutra',
        sortOrder: 1,
        tables: [
          {
            id: one.id,
            label: '1',
            seats: 4,
            sortOrder: 0,
            // Square and not on a plan until someone places it.
            shape: 'square',
            position: null,
            openTab: null,
          },
          expect.objectContaining({ label: '2', seats: 2, openTab: null }),
        ],
      },
      {
        id: terrace.id,
        name: 'Terasa',
        sortOrder: 2,
        tables: [expect.objectContaining({ label: 'T1', seats: 6, openTab: null })],
      },
    ]);

    const moved = await call('PATCH', tokenA, tables(cafe, `tables/${one.id}`), {
      diningAreaId: terrace.id,
      label: 'T2',
    });
    expect([moved.status, moved.body.label, moved.body.diningAreaId]).toEqual([
      200,
      'T2',
      terrace.id,
    ]);
    const closed = await call('POST', tokenA, tables(cafe, `tables/${one.id}/deactivate`), {
      reason: 'Slomljen',
    });
    expect([closed.status, closed.body.isActive]).toEqual([200, false]);
  });

  it('gives a table an outline and a place on the plan, and takes it off again', async () => {
    const area = await created(tables(cafe, 'areas'), { name: 'Sala' });
    const round = await created(tables(cafe, 'tables'), {
      diningAreaId: area.id,
      label: '7',
      seats: 6,
      shape: 'round',
      position: { x: 25, y: 80 },
    });
    expect([round.shape, round.position]).toEqual(['round', { x: 25, y: 80 }]);

    const floor = await call('GET', tokenA, tables(cafe, 'floor'));
    expect((floor.body.areas as Json[])[0]?.tables).toEqual([
      expect.objectContaining({ label: '7', shape: 'round', position: { x: 25, y: 80 } }),
    ]);

    const patch = (body: Json) => call('PATCH', tokenA, tables(cafe, `tables/${round.id}`), body);
    const moved = await patch({ position: { x: 100, y: 0 }, shape: 'rect' });
    expect([moved.status, moved.body.shape, moved.body.position]).toEqual([
      200,
      'rect',
      { x: 100, y: 0 },
    ]);
    // Another change leaves the place alone; `null` takes the table off the plan.
    expect((await patch({ seats: 8 })).body.position).toEqual({ x: 100, y: 0 });
    expect((await patch({ position: null })).body.position).toBeNull();

    // Each cause of a refusal has its own answer.
    expect((await patch({ shape: 'oval' })).body).toEqual({
      error: 'invalid_table_shape',
      input: 'oval',
    });
    expect((await patch({ position: { x: 50, y: 101 } })).body).toEqual({
      error: 'invalid_table_position',
      field: 'y',
    });
    expect((await patch({ position: { x: 12.5, y: 50 } })).body).toEqual({
      error: 'invalid_table_position',
      field: 'x',
    });
    for (const position of [{ x: 50 }, { x: '50', y: 50 }, { x: 50, y: 50, z: 1 }]) {
      const res = await patch({ position });
      expect([res.status, res.body.error]).toEqual([400, 'invalid_body']);
    }
    // Nothing a refusal named was written.
    const after = await call('GET', tokenA, tables(cafe, `tables?diningAreaId=${area.id}`));
    expect((after.body.diningTables as Json[])[0]).toMatchObject({ shape: 'rect', position: null });
  });

  it('refuses what is malformed, missing or taken', async () => {
    const area = await created(tables(cafe, 'areas'), { name: 'Terasa' });
    await created(tables(cafe, 'tables'), { diningAreaId: area.id, label: '5', seats: 4 });

    const post = (rest: string, body: Json) => call('POST', tokenA, tables(cafe, rest), body);
    expect((await post('areas', { name: '' })).body.error).toBe('invalid_body');
    expect((await post('areas', { name: 'X', businessUnitId: hotel })).body.error).toBe(
      'invalid_body',
    );
    expect(await post('areas', { name: 'terasa' })).toMatchObject({
      status: 409,
      body: { error: 'DiningAreaNameAlreadyExists' },
    });
    expect((await post('tables', { diningAreaId: area.id, label: '6' })).status).toBe(400);
    expect((await post('tables', { diningAreaId: area.id, label: '6', seats: 0 })).status).toBe(
      400,
    );
    expect(
      (await post('tables', { diningAreaId: 'not-a-uuid', label: '6', seats: 2 })).body.error,
    ).toBe('invalid_dining_area_id');
    expect(
      await post('tables', { diningAreaId: MISSING_UUID, label: '6', seats: 2 }),
    ).toMatchObject({ status: 404, body: { error: 'dining_area_not_found' } });
    expect(await post('tables', { diningAreaId: area.id, label: '5', seats: 2 })).toMatchObject({
      status: 409,
      body: { error: 'DiningTableLabelAlreadyExists' },
    });
    expect(await post(`areas/${area.id}/deactivate`, {})).toMatchObject({
      status: 409,
      body: { error: 'DiningAreaHasActiveTables', activeTables: 1 },
    });
    expect((await call('PATCH', tokenA, tables(cafe, 'tables/not-a-uuid'), {})).body.error).toBe(
      'invalid_dining_table_id',
    );
    expect((await call('GET', tokenA, tables(cafe, 'areas?cursor=garbage'))).body.error).toBe(
      'invalid_cursor',
    );
  });
});

describe('a table through an evening', () => {
  it('takes rounds, a removal and the payment, and answers with the receipt', async () => {
    const table = await layTable();
    const lines = tables(cafe, `tables/${table}/tab/lines`);

    expect((await call('GET', tokenA, tables(cafe, `tables/${table}/tab`))).body).toEqual({
      tab: null,
    });

    // The first round opens the tab.
    const firstRound = round([
      [beer, 2],
      [espresso, 1],
    ]);
    const first = await call('POST', tokenA, lines, firstRound);
    expect(first.status).toBe(201);
    expect(first.body.repeated).toBe(false);
    expect(tabOf(first)).toMatchObject({
      diningTableId: table,
      status: 'open',
      version: 1,
      openedAt: NOW.toISOString(),
      openedBy: { name: 'Ana' },
      pieces: 3,
      totals: [{ currency: 'EUR', amount: 880 }],
      items: [
        {
          articleName: 'Pivo',
          quantity: 2,
          unitPrice: 350,
          lineTotal: 700,
          currency: 'EUR',
          onSale: true,
        },
        { articleName: 'Espresso', quantity: 1, unitPrice: 180, lineTotal: 180, onSale: true },
      ],
    });
    // The same request again writes nothing.
    const again = await call('POST', tokenA, lines, firstRound);
    expect([again.status, again.body.repeated, tabOf(again).version]).toEqual([200, true, 1]);

    const second = await call('POST', tokenA, lines, round([[beer, 1]]));
    expect([second.status, tabOf(second).version, tabOf(second).pieces]).toEqual([201, 2, 4]);

    // The floor shows the table as served.
    const floor = await call('GET', tokenA, tables(cafe, 'floor'));
    const onFloor = ((floor.body.areas as Json[])[0]?.tables as Json[])[0];
    expect(onFloor?.openTab).toMatchObject({
      id: tabOf(first).id,
      version: 2,
      pieces: 4,
      totals: [{ currency: 'EUR', amount: 1230 }],
    });
    expect(onFloor?.openTab).not.toHaveProperty('items');

    // The espresso was a mistake.
    const removed = await call('POST', tokenA, tables(cafe, `tables/${table}/tab/removals`), {
      clientRequestId: randomUUID(),
      articleId: espresso,
      quantity: 1,
      reason: ' Pogrešan artikl ',
    });
    expect([removed.status, tabOf(removed).version, tabOf(removed).pieces]).toEqual([201, 3, 3]);
    expect((tabOf(removed).items as Json[]).map((i) => i.articleName)).toEqual(['Pivo']);

    // The waiter saw version 2; the tab is at 3.
    const pay = tables(cafe, `tabs/${tabOf(first).id}/pay`);
    const stale = await call('POST', tokenA, pay, payment(2));
    expect([stale.status, stale.body.error, stale.body.version]).toEqual([409, 'TabChanged', 3]);

    const paying = payment(3, { paymentMethod: 'card' });
    const paid = await call('POST', tokenA, pay, paying);
    expect(paid.status).toBe(201);
    // The till's own shape of a receipt, and which tab it paid.
    expect(paid.body).toMatchObject({
      tabId: tabOf(first).id,
      repeated: false,
      receiptNumber: '1/POSL1/1',
      kind: 'sale',
      paymentMethod: 'card',
      operatorName: 'Ana',
      currency: 'EUR',
      total: 1050,
      issuedAt: NOW.toISOString(),
      shiftId,
      fiscal: { status: 'fiscalized', mode: 'simulated', notice: 'OVO NIJE FISKALIZIRANI RAČUN' },
      lines: [{ articleName: 'Pivo', quantity: 3, unitPrice: 350, lineTotal: 1050 }],
    });
    expect(paid.body).not.toHaveProperty('operatorOib');

    const repeat = await call('POST', tokenA, pay, paying);
    expect([repeat.status, repeat.body.repeated, repeat.body.id]).toEqual([
      200,
      true,
      paid.body.id,
    ]);
    const other = await call('POST', tokenA, pay, payment(3));
    expect([other.status, other.body.error, other.body.status]).toEqual([
      409,
      'TabNotOpen',
      'paid',
    ]);

    // The table is free, and the receipt is among the till's.
    expect((await call('GET', tokenA, tables(cafe, `tables/${table}/tab`))).body).toEqual({
      tab: null,
    });
    const receipts = await call('GET', tokenA, till(cafe, 'receipts'));
    expect((receipts.body.receipts as Json[]).map((r) => r.id)).toEqual([paid.body.id]);
    const shift = await call('GET', tokenA, till(cafe, `shifts/${shiftId}`));
    expect((shift.body.totals as Json).saleCount).toBe(1);
  });

  it('refuses a request that is malformed or carries an amount', async () => {
    const table = await layTable();
    const lines = tables(cafe, `tables/${table}/tab/lines`);
    const post = (url: string, body: Json) => call('POST', tokenA, url, body);

    expect((await post(lines, { clientRequestId: randomUUID(), lines: [] })).body.error).toBe(
      'invalid_body',
    );
    expect(
      (
        await post(lines, {
          clientRequestId: randomUUID(),
          lines: [{ articleId: beer, quantity: 1, unitPrice: 1 }],
        })
      ).body.error,
    ).toBe('invalid_body');
    expect((await post(lines, round([[beer, 1000]]))).body.error).toBe('invalid_body');
    expect((await post(lines, round([[beer, 1]], { clientRequestId: 'x' }))).body.error).toBe(
      'invalid_client_request_id',
    );
    expect((await post(lines, round([['not-a-uuid', 1]]))).body.error).toBe('invalid_article_id');
    expect(await post(lines, round([[MISSING_UUID, 1]]))).toMatchObject({
      status: 404,
      body: { error: 'article_not_found', lineNumber: 1 },
    });
    expect(
      await post(tables(cafe, `tables/${MISSING_UUID}/tab/lines`), round([[beer, 1]])),
    ).toMatchObject({ status: 404, body: { error: 'dining_table_not_found' } });

    const noSession = await call('POST', tokenA, lines, round([[beer, 1]]), { staffSession: null });
    expect([noSession.status, noSession.body.error]).toEqual([403, 'staff_session_not_valid']);
    const badSession = await call('POST', tokenA, lines, round([[beer, 1]]), {
      staffSession: 'not-a-session',
    });
    expect([badSession.status, badSession.body.error]).toEqual([403, 'staff_session_not_valid']);

    const removals = tables(cafe, `tables/${table}/tab/removals`);
    const removal = {
      clientRequestId: randomUUID(),
      articleId: beer,
      quantity: 1,
      reason: 'Pogreška',
    };
    expect(await post(removals, removal)).toMatchObject({
      status: 409,
      body: { error: 'NoOpenTab' },
    });
    expect((await post(removals, { ...removal, reason: '   ' })).body.error).toBe('invalid_body');

    const put = await post(lines, round([[beer, 1]]));
    expect(await post(removals, { ...removal, quantity: 2 })).toMatchObject({
      status: 409,
      body: { error: 'NotOnTab', onTab: 1 },
    });

    const pay = tables(cafe, `tabs/${tabOf(put).id}/pay`);
    expect((await post(pay, payment(1, { total: 350 }))).body.error).toBe('invalid_body');
    expect((await post(pay, payment('1'))).body.error).toBe('invalid_body');
    expect((await post(pay, payment(1, { paymentMethod: 'cheque' }))).body.error).toBe(
      'invalid_body',
    );
    expect((await post(pay, payment(1, { tillRegisterId: 'x' }))).body.error).toBe(
      'invalid_till_register_id',
    );
    expect(await post(tables(cafe, `tabs/${MISSING_UUID}/pay`), payment(1))).toMatchObject({
      status: 404,
      body: { error: 'tab_not_found' },
    });
    expect((await post(tables(cafe, 'tabs/not-a-uuid/pay'), payment(1))).body.error).toBe(
      'invalid_tab_id',
    );
  });

  it('answers the till’s refusal as the till would, and leaves the tab open', async () => {
    const table = await layTable();
    const put = await call(
      'POST',
      tokenA,
      tables(cafe, `tables/${table}/tab/lines`),
      round([[beer, 1]]),
    );
    const pay = tables(cafe, `tabs/${tabOf(put).id}/pay`);

    const noRegister = await call(
      'POST',
      tokenA,
      pay,
      payment(1, { tillRegisterId: MISSING_UUID }),
    );
    expect([noRegister.status, noRegister.body.error]).toEqual([404, 'till_register_not_found']);

    const closed = await call('POST', tokenA, till(cafe, `shifts/${shiftId}/close`), {
      countedCash: 5000,
    });
    expect(closed.status).toBe(200);
    const noShift = await call('POST', tokenA, pay, payment(1));
    expect([noShift.status, noShift.body.error]).toEqual([409, 'NoOpenShift']);

    const still = await call('GET', tokenA, tables(cafe, `tables/${table}/tab`));
    expect(tabOf(still)).toMatchObject({ status: 'open', version: 1 });
    expect(
      ((await call('GET', tokenA, till(cafe, 'receipts'))).body.receipts as Json[]).length,
    ).toBe(0);
  });

  it('takes the payment when fiscalization cannot be reached', async () => {
    const table = await layTable();
    const put = await call(
      'POST',
      tokenA,
      tables(cafe, `tables/${table}/tab/lines`),
      round([[espresso, 2]]),
    );
    const paid = await call('POST', tokenA, tables(cafe, `tabs/${tabOf(put).id}/pay`), payment(1), {
      on: appOffline,
    });

    expect(paid.status).toBe(201);
    expect(paid.body).toMatchObject({
      total: 360,
      fiscal: { status: 'pending', jir: null, attempts: 1 },
    });
    expect((await call('GET', tokenA, tables(cafe, `tables/${table}/tab`))).body).toEqual({
      tab: null,
    });
  });
});
