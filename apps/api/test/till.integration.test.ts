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
 * The till through HTTP, on the real module registry and the real
 * presets: setting a venue's till up, ringing up a sale, reading the
 * receipt back, and seeing the sale in the owner's overview. Every
 * fixture is built through the API, the way a client would.
 *
 * The rules themselves are tested in packages/till; this file is about
 * the routes: the guard, validation, status codes and what is sent back.
 */

const TENANT_A = '00000000-0000-0000-0000-00000000bd01';
const TENANT_B = '00000000-0000-0000-0000-00000000bd02';
const USER_A = '00000000-0000-0000-0000-0000000bd0a1';
const USER_B = '00000000-0000-0000-0000-0000000bd0a2';

const OIB_COMPANY = '18683136487';
const OIB_WAITER = '34567890125';
const OIB_SECOND_WAITER = '55500011128';
const MISSING_UUID = '00000000-0000-0000-0000-0000000000aa';
const PIN = '4821';

// 11:00 in Zagreb on 8 December 2026. The app's clock is this, fixed.
const NOW = new Date('2026-12-08T10:00:00.000Z');

let app: FastifyInstance;
/** The same app with a fiscalization that cannot be reached. */
let appOffline: FastifyInstance;
let serviceDb: Database;
let superuserDb: Database;
let tokenA: string;
let tokenB: string;

type Json = Record<string, unknown>;
type Answer = { status: number; body: Json };

/** What `beforeEach` builds: a cafe that has everything a till needs, but no till set up yet. */
let legalEntityId: string;
let accounts: {
  cash: string;
  card: string;
  revenue: string;
  vat: string;
  consumptionTax: string;
  /** For cash movements. */
  safe: string;
  paidOut: string;
};
let cafe: string;
let hotel: string;
let cashRegisterId: string;
let espresso: string;
let waiter: string;

async function cleanupTestData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    for (const table of [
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
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  token: string,
  url: string,
  payload?: Json,
  options: { staffSession?: string; on?: FastifyInstance } = {},
): Promise<Answer> {
  const res = await (options.on ?? app).inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${token}`,
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.staffSession === undefined ? {} : { 'x-staff-session': options.staffSession }),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  // Logging out at a till answers 204 with no body.
  return { status: res.statusCode, body: res.body === '' ? {} : (res.json() as Json) };
}

async function created(url: string, payload: Json): Promise<Json> {
  const res = await call('POST', tokenA, url, payload);
  if (res.status !== 201) {
    throw new Error(`fixture POST ${url} answered ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

const till = (unitId: string, rest: string) => `/v1/business-units/${unitId}/till/${rest}`;

function settingsBody(overrides: Json = {}): Json {
  return {
    revenueAccountId: accounts.revenue,
    vatAccountId: accounts.vat,
    consumptionTaxAccountId: accounts.consumptionTax,
    cardReceivablesAccountId: accounts.card,
    safeAccountId: accounts.safe,
    paidOutAccountId: accounts.paidOut,
    ...overrides,
  };
}

/** Set the cafe's till up and log the waiter in: what a sale needs. */
async function openTill(
  options: { shift: 'open' | 'none' } = { shift: 'open' },
): Promise<{ registerId: string; session: string; shiftId: string | null }> {
  const settings = await call('PUT', tokenA, till(cafe, 'settings'), settingsBody());
  if (settings.status !== 200)
    throw new Error(`fixture settings: ${JSON.stringify(settings.body)}`);
  const register = await created(till(cafe, 'registers'), { cashRegisterId });
  const session = await created(`/v1/business-units/${cafe}/staff/${waiter}/sessions`, {
    pin: PIN,
  });
  const registerId = String(register.id);
  const staffSession = String(session.token);
  if (options.shift === 'none') {
    return { registerId, session: staffSession, shiftId: null };
  }
  // Count the drawer in: 50.00.
  const shift = await call(
    'POST',
    tokenA,
    till(cafe, `registers/${registerId}/shifts`),
    { openingFloat: 5000 },
    { staffSession },
  );
  if (shift.status !== 201) throw new Error(`fixture shift: ${JSON.stringify(shift.body)}`);
  return { registerId, session: staffSession, shiftId: String(shift.body.id) };
}

function saleBody(registerId: string, overrides: Json = {}): Json {
  return {
    tillRegisterId: registerId,
    paymentMethod: 'cash',
    clientRequestId: randomUUID(),
    lines: [{ articleId: espresso, quantity: 2 }],
    ...overrides,
  };
}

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
      { id: TENANT_A, name: 'Till API Test Tenant A' },
      { id: TENANT_B, name: 'Till API Test Tenant B' },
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
  legalEntityId = String(
    (await created('/v1/legal-entities', { name: 'Till API Co', oib: OIB_COMPANY })).id,
  );
  const account = async (code: string, accountType: string) =>
    String(
      (await created('/v1/accounts', { legalEntityId, code, name: `Account ${code}`, accountType }))
        .id,
    );
  accounts = {
    cash: await account('1000', 'asset'),
    card: await account('1200', 'asset'),
    revenue: await account('7500', 'revenue'),
    vat: await account('2400', 'liability'),
    consumptionTax: await account('2410', 'liability'),
    safe: await account('1010', 'asset'),
    paidOut: await account('6290', 'expense'),
  };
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
  // A cafe's preset switches on the catalog and the till. So does every
  // other preset by now, so the hotel has its till switched off by
  // hand: accommodation, which depends on it, first.
  cafe = String(
    (await created('/v1/business-units', { legalEntityId, name: 'Caffe bar', industry: 'cafe' }))
      .id,
  );
  hotel = String(
    (await created('/v1/business-units', { legalEntityId, name: 'Hotel', industry: 'hotel' })).id,
  );
  for (const moduleKey of ['accommodation', 'till']) {
    const off = await call(
      'POST',
      tokenA,
      `/v1/business-units/${hotel}/modules/${moduleKey}/disable`,
      {},
    );
    if (off.status !== 200) throw new Error(`fixture: ${moduleKey} was not switched off`);
  }
  const premises = await created('/v1/business-premises', {
    legalEntityId,
    code: 'POSL1',
    name: 'Caffe bar',
    address: { street: 'Trg 1', postalCode: '10000', city: 'Zagreb', country: 'HR' },
  });
  cashRegisterId = String(
    (
      await created('/v1/cash-registers', {
        businessPremisesId: premises.id,
        code: '1',
        name: 'Šank',
        currency: 'EUR',
        linkedAccountId: accounts.cash,
      })
    ).id,
  );
  const group = await created(`/v1/business-units/${cafe}/catalog/article-groups`, {
    name: 'Kava',
  });
  espresso = String(
    (
      await created(`/v1/business-units/${cafe}/catalog/articles`, {
        articleGroupId: group.id,
        name: 'Espresso',
        price: { amount: 180, currency: 'EUR' },
        taxClassId: drinksTax,
      })
    ).id,
  );
  waiter = String(
    (
      await created('/v1/staff', {
        name: 'Ana',
        pin: PIN,
        oib: OIB_WAITER,
        businessUnitIds: [cafe],
        // A new staff member holds no permission until given one (ADR 0026, decision 16).
        permissions: ['cancel-receipts', 'take-back-cash'],
      })
    ).id,
  );
});

describe('the till behind its switch', () => {
  it('is on for a cafe and off for a venue that has it switched off, reads included', async () => {
    // On, but not set up yet: the route answers for itself.
    const cafeSettings = await call('GET', tokenA, till(cafe, 'settings'));
    expect([cafeSettings.status, cafeSettings.body.error]).toEqual([
      404,
      'till_settings_not_found',
    ]);

    for (const [method, rest, payload] of [
      ['GET', 'settings', undefined],
      ['PUT', 'settings', settingsBody()],
      ['GET', 'registers', undefined],
      ['POST', 'registers', { cashRegisterId }],
      ['GET', 'receipts', undefined],
      ['POST', 'receipts', saleBody(MISSING_UUID)],
      ['GET', `receipts/${MISSING_UUID}`, undefined],
      ['POST', `receipts/${MISSING_UUID}/cancel`, { reason: 'x', clientRequestId: MISSING_UUID }],
      ['POST', `registers/${MISSING_UUID}/shifts`, { openingFloat: 0 }],
      ['GET', `registers/${MISSING_UUID}/shifts/current`, undefined],
      ['GET', 'shifts', undefined],
      ['GET', `shifts/${MISSING_UUID}`, undefined],
      ['POST', `shifts/${MISSING_UUID}/close`, { countedCash: 0 }],
      [
        'POST',
        `registers/${MISSING_UUID}/cash-movements`,
        { kind: 'to_safe', amount: 1, clientRequestId: MISSING_UUID },
      ],
      [
        'POST',
        `cash-movements/${MISSING_UUID}/reverse`,
        { reason: 'x', clientRequestId: MISSING_UUID },
      ],
      ['GET', 'cash-movements', undefined],
    ] as const) {
      const off = await call(method, tokenA, till(hotel, rest), payload);
      expect([method, rest, off.status, off.body.error]).toEqual([
        method,
        rest,
        403,
        'module_not_enabled',
      ]);
    }
  });

  it('keeps receipts while switched off and serves them again when switched back on', async () => {
    const { registerId, session } = await openTill();
    const sale = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: session,
    });
    expect(sale.status).toBe(201);

    // Table service has the till issue its receipts, so it goes off first.
    const tables = `/v1/business-units/${cafe}/modules/table-service/disable`;
    expect((await call('POST', tokenA, tables, {})).status).toBe(200);
    const off = await call('POST', tokenA, `/v1/business-units/${cafe}/modules/till/disable`, {});
    expect(off.status).toBe(200);
    const refused = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: session,
    });
    expect([refused.status, refused.body.error]).toEqual([403, 'module_not_enabled']);
    expect((await call('GET', tokenA, till(cafe, `receipts/${String(sale.body.id)}`))).status).toBe(
      403,
    );

    await call('POST', tokenA, `/v1/business-units/${cafe}/modules/till/enable`, {});
    const back = await call('GET', tokenA, till(cafe, `receipts/${String(sale.body.id)}`));
    expect([back.status, back.body.receiptNumber]).toEqual([200, '1/POSL1/1']);
  });

  it('answers 404 for an unknown venue and for another tenant’s venue', async () => {
    const unknown = await call('GET', tokenA, till(MISSING_UUID, 'receipts'));
    expect([unknown.status, unknown.body.error]).toEqual([404, 'business_unit_not_found']);
    const foreign = await call('GET', tokenB, till(cafe, 'receipts'));
    expect([foreign.status, foreign.body.error]).toEqual([404, 'business_unit_not_found']);
  });
});

describe('till settings over HTTP', () => {
  it('stores the four accounts and serves them back', async () => {
    const put = await call('PUT', tokenA, till(cafe, 'settings'), settingsBody());
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({
      businessUnitId: cafe,
      legalEntityId,
      revenueAccountId: accounts.revenue,
      vatAccountId: accounts.vat,
      consumptionTaxAccountId: accounts.consumptionTax,
      cardReceivablesAccountId: accounts.card,
    });
    const get = await call('GET', tokenA, till(cafe, 'settings'));
    expect([get.status, get.body]).toEqual([200, put.body]);
  });

  it('refuses malformed, unknown and unsuitable accounts with distinct answers', async () => {
    const { revenueAccountId: _dropped, ...withoutRevenue } = settingsBody();
    const cases: Array<[Json, number, string]> = [
      [withoutRevenue, 400, 'invalid_body'],
      [settingsBody({ legalEntityId }), 400, 'invalid_body'],
      [settingsBody({ vatAccountId: 'nope' }), 400, 'invalid_account_id'],
      [settingsBody({ vatAccountId: MISSING_UUID }), 404, 'till_account_not_found'],
      // Tax on a revenue account would be shown to the owner as takings.
      [settingsBody({ vatAccountId: accounts.revenue }), 409, 'TillAccountWrongType'],
      [settingsBody({ revenueAccountId: accounts.cash }), 409, 'TillAccountWrongType'],
    ];
    for (const [payload, status, error] of cases) {
      const res = await call('PUT', tokenA, till(cafe, 'settings'), payload);
      expect([JSON.stringify(payload), res.status, res.body.error]).toEqual([
        JSON.stringify(payload),
        status,
        error,
      ]);
    }
    const wrong = await call(
      'PUT',
      tokenA,
      till(cafe, 'settings'),
      settingsBody({ vatAccountId: accounts.revenue }),
    );
    expect(wrong.body).toMatchObject({ role: 'vat', expected: 'liability', actual: 'revenue' });
    // Nothing was stored by any of them.
    expect((await call('GET', tokenA, till(cafe, 'settings'))).status).toBe(404);
  });
});

describe('till registers over HTTP', () => {
  it('attaches a cash register and lists it with what a screen needs', async () => {
    const res = await call('POST', tokenA, till(cafe, 'registers'), { cashRegisterId });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      businessUnitId: cafe,
      cashRegisterId,
      cashRegister: {
        code: '1',
        name: 'Šank',
        premisesCode: 'POSL1',
        currency: 'EUR',
        linkedAccountId: accounts.cash,
        isActive: true,
        premisesIsActive: true,
      },
      canSell: true,
      years: [],
      isActive: true,
    });

    const list = await call('GET', tokenA, till(cafe, 'registers'));
    expect([list.status, list.body.registers]).toEqual([200, [res.body]]);
  });

  it('deactivates and reactivates a register', async () => {
    const register = await created(till(cafe, 'registers'), { cashRegisterId });
    const url = till(cafe, `registers/${String(register.id)}`);

    const off = await call('POST', tokenA, `${url}/deactivate`, { reason: 'broken' });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ isActive: false, canSell: false });
    expect((await call('GET', tokenA, till(cafe, 'registers'))).body.registers).toEqual([]);
    const all = await call('GET', tokenA, till(cafe, 'registers?includeInactive=true'));
    expect((all.body.registers as Json[]).map((r) => r.id)).toEqual([register.id]);

    const on = await call('POST', tokenA, `${url}/reactivate`, {});
    expect(on.body).toMatchObject({ isActive: true, canSell: true, deactivatedAt: null });
  });

  it('sets the first number of a year, until the register has issued in it', async () => {
    const { registerId, session } = await openTill();
    const url = till(cafe, `registers/${registerId}/years/2026`);

    const set = await call('PUT', tokenA, url, { firstNumber: 4712 });
    expect([set.status, set.body]).toEqual([
      200,
      { tillRegisterId: registerId, year: 2026, firstNumber: 4712 },
    ]);
    const listed = await call('GET', tokenA, till(cafe, 'registers'));
    expect((listed.body.registers as Json[])[0]?.years).toEqual([
      { year: 2026, firstNumber: 4712 },
    ]);

    const sale = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: session,
    });
    expect([sale.status, sale.body.receiptNumber]).toEqual([201, '4712/POSL1/1']);

    const tooLate = await call('PUT', tokenA, url, { firstNumber: 1 });
    expect([tooLate.status, tooLate.body]).toEqual([
      409,
      {
        error: 'RegisterAlreadyIssuedInYear',
        kind: 'RegisterAlreadyIssuedInYear',
        year: 2026,
        lastNumber: 4712,
      },
    ]);
  });

  it('refuses malformed, unknown and conflicting input with distinct answers', async () => {
    const register = await created(till(cafe, 'registers'), { cashRegisterId });
    const years = (rest: string) => till(cafe, `registers/${String(register.id)}/years/${rest}`);

    const cases: Array<['POST' | 'PUT', string, Json, number, string]> = [
      ['POST', till(cafe, 'registers'), {}, 400, 'invalid_body'],
      [
        'POST',
        till(cafe, 'registers'),
        { cashRegisterId, businessUnitId: cafe },
        400,
        'invalid_body',
      ],
      [
        'POST',
        till(cafe, 'registers'),
        { cashRegisterId: 'nope' },
        400,
        'invalid_cash_register_id',
      ],
      [
        'POST',
        till(cafe, 'registers'),
        { cashRegisterId: MISSING_UUID },
        404,
        'cash_register_not_found',
      ],
      ['POST', till(cafe, 'registers'), { cashRegisterId }, 409, 'CashRegisterAlreadyAttached'],
      ['POST', till(cafe, 'registers/nope/deactivate'), {}, 400, 'invalid_till_register_id'],
      [
        'POST',
        till(cafe, `registers/${MISSING_UUID}/deactivate`),
        {},
        404,
        'till_register_not_found',
      ],
      ['PUT', years('2026'), { firstNumber: '5' }, 400, 'invalid_body'],
      ['PUT', years('2026'), { firstNumber: 1.5 }, 400, 'invalid_body'],
      ['PUT', years('2026'), { firstNumber: 0 }, 400, 'invalid_first_number'],
      ['PUT', years('next'), { firstNumber: 5 }, 400, 'invalid_number_year'],
      ['PUT', years('1999'), { firstNumber: 5 }, 400, 'invalid_number_year'],
      [
        'PUT',
        till(cafe, `registers/${MISSING_UUID}/years/2026`),
        { firstNumber: 5 },
        404,
        'till_register_not_found',
      ],
    ];
    for (const [method, url, payload, status, error] of cases) {
      const res = await call(method, tokenA, url, payload);
      expect([method, url, JSON.stringify(payload), res.status, res.body.error]).toEqual([
        method,
        url,
        JSON.stringify(payload),
        status,
        error,
      ]);
    }
  });
});

describe('ringing up a sale over HTTP', () => {
  it('issues a receipt from articles and quantities alone, and serves it back', async () => {
    const { registerId, session } = await openTill();
    const body = saleBody(registerId);

    const res = await call('POST', tokenA, till(cafe, 'receipts'), body, { staffSession: session });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      businessUnitId: cafe,
      legalEntityId,
      tillRegisterId: registerId,
      cashRegisterId,
      receiptNumber: '1/POSL1/1',
      number: 1,
      numberYear: 2026,
      premisesCode: 'POSL1',
      registerCode: '1',
      issuedAt: NOW.toISOString(),
      businessDate: '2026-12-08',
      staffMemberId: waiter,
      operatorName: 'Ana',
      paymentMethod: 'cash',
      currency: 'EUR',
      // 2 × 1.80 at VAT 25 % and consumption tax 3 %:
      // 360 × 2500 / 12800 = 70.31 → 70; 360 × 300 / 12800 = 8.44 → 8.
      total: 360,
      totalNet: 282,
      totalVat: 70,
      totalConsumptionTax: 8,
      clientRequestId: body.clientRequestId,
      repeated: false,
      lines: [
        {
          lineNumber: 1,
          articleId: espresso,
          articleName: 'Espresso',
          articleGroupName: 'Kava',
          quantity: 2,
          unitPrice: 180,
          lineTotal: 360,
          vatRateBp: 2500,
          consumptionTaxRateBp: 300,
        },
      ],
      taxes: [
        {
          vatRateBp: 2500,
          consumptionTaxRateBp: 300,
          gross: 360,
          net: 282,
          vat: 70,
          consumptionTax: 8,
        },
      ],
      fiscal: {
        status: 'fiscalized',
        mode: 'simulated',
        fiscalizedAt: NOW.toISOString(),
        attempts: 1,
        lastError: null,
        notice: 'OVO NIJE FISKALIZIRANI RAČUN',
      },
    });
    const fiscal = res.body.fiscal as Json;
    expect(fiscal.zki).toMatch(/^[0-9a-f]{32}$/);
    expect(fiscal.jir).toMatch(/^[0-9a-f-]{36}$/);
    // The operator's OIB goes to the tax authority, not to a screen.
    expect(JSON.stringify(res.body)).not.toContain(OIB_WAITER);

    const { repeated: _repeated, ...receipt } = res.body;
    const read = await call('GET', tokenA, till(cafe, `receipts/${String(res.body.id)}`));
    // Read back, the receipt also says who issued it, for whoever prints it
    // (ADR 0022, "Printing a receipt"): the company and its premises.
    const { issuer, ...served } = read.body;
    expect([read.status, served]).toEqual([200, receipt]);
    expect(issuer).toEqual({
      name: 'Till API Co',
      oib: OIB_COMPANY,
      premises: {
        code: 'POSL1',
        name: 'Caffe bar',
        address: { street: 'Trg 1', postalCode: '10000', city: 'Zagreb', country: 'HR' },
      },
    });
    // The answer to the sale itself and the listing do not carry it.
    expect(res.body).not.toHaveProperty('issuer');
    const list = await call('GET', tokenA, till(cafe, 'receipts'));
    expect((list.body.receipts as Json[])[0]).not.toHaveProperty('issuer');
  });

  it('answers a repeated request with the same receipt and 200', async () => {
    const { registerId, session } = await openTill();
    const body = saleBody(registerId);
    const first = await call('POST', tokenA, till(cafe, 'receipts'), body, {
      staffSession: session,
    });
    const retry = await call('POST', tokenA, till(cafe, 'receipts'), body, {
      staffSession: session,
    });

    expect([first.status, retry.status]).toEqual([201, 200]);
    expect(retry.body).toEqual({ ...first.body, repeated: true });

    const list = await call('GET', tokenA, till(cafe, 'receipts'));
    expect((list.body.receipts as Json[]).map((r) => r.id)).toEqual([first.body.id]);
  });

  it('lists receipts newest first, in pages, without their lines', async () => {
    const { registerId, session } = await openTill();
    const ids: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
        staffSession: session,
      });
      ids.push(res.body.id);
    }

    // The clock is fixed, so all three carry one time; the id breaks the tie.
    const first = await call('GET', tokenA, till(cafe, 'receipts?limit=2'));
    expect(first.status).toBe(200);
    const firstPage = first.body.receipts as Json[];
    expect(firstPage).toHaveLength(2);
    expect(firstPage[0]).not.toHaveProperty('lines');
    expect(typeof first.body.nextCursor).toBe('string');

    const second = await call(
      'GET',
      tokenA,
      till(cafe, `receipts?limit=2&cursor=${String(first.body.nextCursor)}`),
    );
    const secondPage = second.body.receipts as Json[];
    expect(second.body.nextCursor).toBeNull();
    expect([...firstPage, ...secondPage].map((r) => r.id).sort()).toEqual([...ids].sort());

    const none = await call('GET', tokenA, till(cafe, 'receipts?businessDateFrom=2026-12-09'));
    expect(none.body.receipts).toEqual([]);
    const today = await call(
      'GET',
      tokenA,
      till(
        cafe,
        `receipts?businessDateFrom=2026-12-08&businessDateTo=2026-12-08&staffMemberId=${waiter}&tillRegisterId=${registerId}`,
      ),
    );
    expect(today.body.receipts).toHaveLength(3);

    for (const [query, error] of [
      ['businessDateFrom=8.12.2026', 'invalid_query'],
      ['tillRegisterId=nope', 'invalid_till_register_id'],
      ['staffMemberId=nope', 'invalid_staff_member_id'],
      ['cursor=nope', 'invalid_cursor'],
      ['limit=0', 'invalid_query'],
    ]) {
      const bad = await call('GET', tokenA, till(cafe, `receipts?${query}`));
      expect([query, bad.status, bad.body.error]).toEqual([query, 400, error]);
    }
  });

  it('shows the sale in the owner’s overview, without the tax', async () => {
    const { registerId, session } = await openTill();
    await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: session,
    });
    await call(
      'POST',
      tokenA,
      till(cafe, 'receipts'),
      saleBody(registerId, {
        paymentMethod: 'card',
        lines: [{ articleId: espresso, quantity: 1 }],
      }),
      { staffSession: session },
    );

    const overview = await call(
      'GET',
      tokenA,
      '/v1/overview?from=2026-12-01&to=2026-12-31&granularity=day',
    );
    expect(overview.status).toBe(200);
    const line = (overview.body.businessUnits as Json[]).find(
      (l) => (l.businessUnit as Json).id === cafe,
    );
    // 282 net of the first sale; the second: 180 − 35 − 4 = 141.
    expect(line?.totals).toEqual([{ currency: 'EUR', revenue: 423, expenses: 0, result: 423 }]);
    expect(overview.body.unassigned).toEqual([]);
  });

  it('answers 403, never 401, when nobody is logged in at the till', async () => {
    const { registerId, session } = await openTill();
    const noHeader = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId));
    expect([noHeader.status, noHeader.body]).toEqual([403, { error: 'staff_session_not_valid' }]);

    const garbage = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: 'not-a-token',
    });
    expect([garbage.status, garbage.body.error]).toEqual([403, 'staff_session_not_valid']);

    await call(
      'POST',
      tokenA,
      `/v1/business-units/${cafe}/staff-sessions/end`,
      {},
      {
        staffSession: session,
      },
    );
    const loggedOut = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: session,
    });
    expect([loggedOut.status, loggedOut.body.error]).toEqual([403, 'staff_session_not_valid']);

    expect((await call('GET', tokenA, till(cafe, 'receipts'))).body.receipts).toEqual([]);
  });

  it('refuses a malformed sale, and one that names amounts, with 400', async () => {
    const { registerId, session } = await openTill();
    const line = { articleId: espresso, quantity: 1 };
    const cases: Array<[Json, string]> = [
      [saleBody(registerId, { lines: [] }), 'invalid_body'],
      [saleBody(registerId, { lines: undefined }), 'invalid_body'],
      [saleBody(registerId, { lines: [{ ...line, quantity: 0 }] }), 'invalid_body'],
      [saleBody(registerId, { lines: [{ ...line, quantity: 1.5 }] }), 'invalid_body'],
      [saleBody(registerId, { lines: [{ ...line, quantity: 10000 }] }), 'invalid_body'],
      // The server reads prices itself; a client that sends one is told so.
      [saleBody(registerId, { lines: [{ ...line, unitPrice: 1 }] }), 'invalid_body'],
      [saleBody(registerId, { total: 1 }), 'invalid_body'],
      [saleBody(registerId, { paymentMethod: 'voucher' }), 'invalid_body'],
      [saleBody(registerId, { businessUnitId: cafe }), 'invalid_body'],
      [saleBody(registerId, { clientRequestId: 'sale-17' }), 'invalid_client_request_id'],
      [saleBody('nope'), 'invalid_till_register_id'],
      [
        saleBody(registerId, { lines: [line, { ...line, articleId: 'nope' }] }),
        'invalid_article_id',
      ],
    ];
    for (const [payload, error] of cases) {
      const res = await call('POST', tokenA, till(cafe, 'receipts'), payload, {
        staffSession: session,
      });
      expect([JSON.stringify(payload), res.status, res.body.error]).toEqual([
        JSON.stringify(payload),
        400,
        error,
      ]);
    }
    const badLine = await call(
      'POST',
      tokenA,
      till(cafe, 'receipts'),
      saleBody(registerId, { lines: [line, { ...line, articleId: 'nope' }] }),
      { staffSession: session },
    );
    expect(badLine.body.lineNumber).toBe(2);

    for (const [url, error] of [['receipts/nope', 'invalid_receipt_id']] as const) {
      const res = await call('GET', tokenA, till(cafe, url));
      expect([res.status, res.body.error]).toEqual([400, error]);
    }
    expect((await call('GET', tokenA, till(cafe, 'receipts'))).body.receipts).toEqual([]);
  });

  it('refuses a sale that cannot be made, with 404 or 409 and the reason', async () => {
    const { registerId, session } = await openTill();
    const sell = (payload: Json, staffSession: string = session) =>
      call('POST', tokenA, till(cafe, 'receipts'), payload, { staffSession });

    const unknownRegister = await sell(saleBody(MISSING_UUID));
    expect([unknownRegister.status, unknownRegister.body.error]).toEqual([
      404,
      'till_register_not_found',
    ]);

    const unknownArticle = await sell(
      saleBody(registerId, { lines: [{ articleId: MISSING_UUID, quantity: 1 }] }),
    );
    expect([unknownArticle.status, unknownArticle.body]).toEqual([
      404,
      {
        error: 'article_not_found',
        kind: 'ArticleNotFound',
        lineNumber: 1,
        articleId: MISSING_UUID,
      },
    ]);

    // Someone without an OIB cannot ring up a sale.
    const temp = await created('/v1/staff', { name: 'Novi', pin: PIN, businessUnitIds: [cafe] });
    const tempSession = await created(
      `/v1/business-units/${cafe}/staff/${String(temp.id)}/sessions`,
      { pin: PIN },
    );
    const noOib = await sell(saleBody(registerId), String(tempSession.token));
    expect([noOib.status, noOib.body.error]).toEqual([409, 'StaffMemberHasNoOib']);

    // A free article alone is a receipt for nothing.
    const group = await created(`/v1/business-units/${cafe}/catalog/article-groups`, {
      name: 'Gratis',
    });
    const tax = (await call('GET', tokenA, '/v1/tax-classes')).body.taxClasses as Json[];
    const water = await created(`/v1/business-units/${cafe}/catalog/articles`, {
      articleGroupId: group.id,
      name: 'Voda',
      price: { amount: 0, currency: 'EUR' },
      taxClassId: tax[0]?.id,
    });
    const nothing = await sell(
      saleBody(registerId, { lines: [{ articleId: water.id, quantity: 1 }] }),
    );
    expect([nothing.status, nothing.body.error]).toEqual([409, 'ZeroTotal']);

    await call(
      'POST',
      tokenA,
      `/v1/business-units/${cafe}/catalog/articles/${espresso}/deactivate`,
      {},
    );
    const retired = await sell(saleBody(registerId));
    expect([retired.status, retired.body.error]).toEqual([409, 'ArticleInactive']);
    await call(
      'POST',
      tokenA,
      `/v1/business-units/${cafe}/catalog/articles/${espresso}/reactivate`,
      {},
    );

    await call('POST', tokenA, till(cafe, `registers/${registerId}/deactivate`), {});
    const closedRegister = await sell(saleBody(registerId));
    expect([closedRegister.status, closedRegister.body]).toEqual([
      409,
      {
        error: 'TillRegisterNotUsable',
        kind: 'TillRegisterNotUsable',
        tillRegisterId: registerId,
        reason: 'till_register_inactive',
      },
    ]);

    // None of it issued a receipt or used a number.
    expect((await call('GET', tokenA, till(cafe, 'receipts'))).body.receipts).toEqual([]);
    await call('POST', tokenA, till(cafe, `registers/${registerId}/reactivate`), {});
    const fine = await sell(saleBody(registerId));
    expect([fine.status, fine.body.receiptNumber]).toEqual([201, '1/POSL1/1']);
  });

  it('refuses a sale at a unit whose till is not set up, and when the ledger refuses the entry', async () => {
    // The till is on (preset) but has no settings yet.
    const session = await created(`/v1/business-units/${cafe}/staff/${waiter}/sessions`, {
      pin: PIN,
    });
    const notSetUp = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(MISSING_UUID), {
      staffSession: String(session.token),
    });
    expect([notSetUp.status, notSetUp.body.error]).toEqual([409, 'TillNotSetUp']);

    const { registerId, session: open } = await openTill();
    await call('POST', tokenA, `/v1/accounts/${accounts.revenue}/deactivate`, {});
    const refused = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: open,
    });
    expect([refused.status, refused.body]).toEqual([
      409,
      { error: 'LedgerRefused', kind: 'LedgerRefused', reason: 'AccountInactive' },
    ]);
    expect((await call('GET', tokenA, till(cafe, 'receipts'))).body.receipts).toEqual([]);
  });

  it('still issues the receipt when fiscalization cannot be reached, and says it is pending', async () => {
    const { registerId, session } = await openTill();
    const res = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: session,
      on: appOffline,
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      receiptNumber: '1/POSL1/1',
      total: 360,
      fiscal: {
        status: 'pending',
        mode: 'simulated',
        zki: null,
        jir: null,
        fiscalizedAt: null,
        attempts: 1,
        lastError: {
          kind: 'unavailable',
          code: 'unavailable',
          message: 'no connection',
          at: NOW.toISOString(),
        },
        notice: 'OVO NIJE FISKALIZIRANI RAČUN',
      },
    });
  });

  it('has no way to edit or delete a receipt', async () => {
    const { registerId, session } = await openTill();
    const sale = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: session,
    });
    const url = till(cafe, `receipts/${String(sale.body.id)}`);
    expect((await call('PATCH', tokenA, url, { total: 1 })).status).toBe(404);
    expect((await call('DELETE', tokenA, url)).status).toBe(404);
  });
});

describe('the trading day over HTTP', () => {
  it('is empty before the first sale, then counts sales and cancellations of the business day', async () => {
    const { registerId, session } = await openTill();

    const before = await call('GET', tokenA, till(cafe, 'trading-day'));
    expect([before.status, before.body]).toEqual([
      200,
      {
        businessDate: '2026-12-08',
        comparableDate: '2026-12-01',
        asOf: NOW.toISOString(),
        currencies: [],
      },
    ]);

    // Two espressos (2.82 without tax), twice; the second is taken back.
    const first = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: session,
    });
    const second = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: session,
    });
    expect([first.status, second.status]).toEqual([201, 201]);
    const cancelled = await call(
      'POST',
      tokenA,
      till(cafe, `receipts/${String(second.body.id)}/cancel`),
      { reason: 'rung up twice', clientRequestId: randomUUID() },
      { staffSession: session },
    );
    expect(cancelled.status).toBe(201);

    const after = await call('GET', tokenA, till(cafe, 'trading-day'));
    expect(after.status).toBe(200);
    const nothing = { sales: 0, transactions: 0, items: 0 };
    const sold = { sales: 282, transactions: 1, items: 2 };
    expect(after.body.currencies).toEqual([
      {
        currency: 'EUR',
        today: sold,
        comparableSoFar: nothing,
        comparableWholeDay: nothing,
        // 11:00 in Zagreb: one hour, the current one.
        hours: [{ hour: 11, reached: true, today: sold, comparable: nothing }],
      },
    ]);
  });

  it('is switched off with the till, and unknown to another tenant', async () => {
    const atHotel = await call('GET', tokenA, till(hotel, 'trading-day'));
    expect([atHotel.status, atHotel.body.error]).toEqual([403, 'module_not_enabled']);
    const foreign = await call('GET', tokenB, till(cafe, 'trading-day'));
    expect([foreign.status, foreign.body.error]).toEqual([404, 'business_unit_not_found']);
  });
});

describe('sales by article over HTTP', () => {
  it('adds up what each article sold in the range, without tax', async () => {
    const { registerId, session } = await openTill();
    const sale = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: session,
    });
    expect(sale.status).toBe(201);

    const res = await call(
      'GET',
      tokenA,
      till(cafe, 'article-sales?from=2026-12-01&to=2026-12-08'),
    );
    expect([res.status, res.body]).toEqual([
      200,
      {
        from: '2026-12-01',
        to: '2026-12-08',
        // Two espressos: 3.60 with tax, 2.82 without.
        articles: [{ articleId: espresso, currency: 'EUR', quantity: 2, sales: 282 }],
      },
    ]);

    const before = await call(
      'GET',
      tokenA,
      till(cafe, 'article-sales?from=2026-12-01&to=2026-12-07'),
    );
    expect(before.body.articles).toEqual([]);
  });

  it('refuses a missing, malformed or oversized range, and follows the switch', async () => {
    const answers = [];
    for (const query of [
      '',
      '?from=2026-12-01',
      '?from=2026-02-30&to=2026-12-08',
      '?from=x&to=y',
    ]) {
      const res = await call('GET', tokenA, till(cafe, `article-sales${query}`));
      answers.push([res.status, res.body.error]);
    }
    expect(answers).toEqual(Array.from({ length: 4 }, () => [400, 'invalid_query']));

    for (const query of ['?from=2026-12-08&to=2026-12-01', '?from=2025-01-01&to=2026-12-08']) {
      const res = await call('GET', tokenA, till(cafe, `article-sales${query}`));
      expect([res.status, res.body.error]).toEqual([400, 'invalid_range']);
    }

    const atHotel = await call(
      'GET',
      tokenA,
      till(hotel, 'article-sales?from=2026-12-01&to=2026-12-08'),
    );
    expect([atHotel.status, atHotel.body.error]).toEqual([403, 'module_not_enabled']);
    const foreign = await call(
      'GET',
      tokenB,
      till(cafe, 'article-sales?from=2026-12-01&to=2026-12-08'),
    );
    expect([foreign.status, foreign.body.error]).toEqual([404, 'business_unit_not_found']);
  });
});

describe('sales over time over HTTP', () => {
  it('adds the receipts up per business date and local hour, without tax', async () => {
    const { registerId, session } = await openTill();
    const sale = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: session,
    });
    expect(sale.status).toBe(201);

    const res = await call('GET', tokenA, till(cafe, 'sales?from=2026-12-01&to=2026-12-08'));
    expect([res.status, res.body]).toEqual([
      200,
      {
        from: '2026-12-01',
        to: '2026-12-08',
        dayStartHour: 0,
        // Two espressos: 3.60 with tax, 2.82 without, at 11:00 in Zagreb.
        days: [
          { businessDate: '2026-12-08', currency: 'EUR', sales: 282, transactions: 1, items: 2 },
        ],
        hours: [
          {
            businessDate: '2026-12-08',
            hour: 11,
            currency: 'EUR',
            sales: 282,
            transactions: 1,
            items: 2,
          },
        ],
      },
    ]);

    const before = await call('GET', tokenA, till(cafe, 'sales?from=2026-12-01&to=2026-12-07'));
    expect([before.body.days, before.body.hours]).toEqual([[], []]);
  });

  it('refuses a missing, malformed or oversized range, and follows the switch', async () => {
    for (const query of [
      '',
      '?from=2026-12-01',
      '?from=2026-02-30&to=2026-12-08',
      '?to=2026-12-08&x=1',
    ]) {
      const res = await call('GET', tokenA, till(cafe, `sales${query}`));
      expect([query, res.status, res.body.error]).toEqual([query, 400, 'invalid_query']);
    }
    for (const query of ['?from=2026-12-08&to=2026-12-01', '?from=2025-01-01&to=2026-12-08']) {
      const res = await call('GET', tokenA, till(cafe, `sales${query}`));
      expect([res.status, res.body.error]).toEqual([400, 'invalid_range']);
    }

    const atHotel = await call('GET', tokenA, till(hotel, 'sales?from=2026-12-01&to=2026-12-08'));
    expect([atHotel.status, atHotel.body.error]).toEqual([403, 'module_not_enabled']);
    const foreign = await call('GET', tokenB, till(cafe, 'sales?from=2026-12-01&to=2026-12-08'));
    expect([foreign.status, foreign.body.error]).toEqual([404, 'business_unit_not_found']);
  });
});

describe('cancelling a receipt over HTTP', () => {
  const cancelUrl = (receiptId: unknown) => till(cafe, `receipts/${String(receiptId)}/cancel`);
  const cancelBody = (overrides: Json = {}): Json => ({
    reason: 'rung up by mistake',
    clientRequestId: randomUUID(),
    ...overrides,
  });

  /** Open the till and ring up 2 espressos: receipt 1/POSL1/1 for 3.60. */
  async function aSale(): Promise<{ sale: Json; registerId: string; session: string }> {
    const { registerId, session } = await openTill();
    const res = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: session,
    });
    if (res.status !== 201) throw new Error(`fixture sale: ${JSON.stringify(res.body)}`);
    return { sale: res.body, registerId, session };
  }

  it('issues the receipt that takes the first one back, and each names the other', async () => {
    const { sale, session } = await aSale();

    const res = await call(
      'POST',
      tokenA,
      cancelUrl(sale.id),
      cancelBody({ reason: '  wrong table  ' }),
      { staffSession: session },
    );
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      kind: 'cancellation',
      cancelsReceiptId: sale.id,
      cancellationReason: 'wrong table',
      cancelledByReceiptId: null,
      cancels: { id: sale.id, receiptNumber: '1/POSL1/1', issuedAt: sale.issuedAt },
      cancelledBy: null,
      // The next number of the same sequence.
      receiptNumber: '2/POSL1/1',
      paymentMethod: 'cash',
      currency: 'EUR',
      total: -360,
      totalNet: -282,
      totalVat: -70,
      totalConsumptionTax: -8,
      repeated: false,
      lines: [
        { lineNumber: 1, articleName: 'Espresso', quantity: -2, unitPrice: 180, lineTotal: -360 },
      ],
      taxes: [
        {
          vatRateBp: 2500,
          consumptionTaxRateBp: 300,
          gross: -360,
          net: -282,
          vat: -70,
          consumptionTax: -8,
        },
      ],
      fiscal: { status: 'fiscalized', mode: 'simulated', notice: 'OVO NIJE FISKALIZIRANI RAČUN' },
    });

    // The sale reads as it was issued, and now says what cancelled it.
    const original = await call('GET', tokenA, till(cafe, `receipts/${String(sale.id)}`));
    const { repeated: _repeated, ...asIssued } = sale;
    // A receipt read back also says who issued it; the rest is as it was issued.
    const { issuer: _issuer, ...read } = original.body;
    expect(read).toEqual({
      ...asIssued,
      cancelledByReceiptId: res.body.id,
      cancelledBy: { id: res.body.id, receiptNumber: '2/POSL1/1', issuedAt: res.body.issuedAt },
    });

    const cancellations = await call('GET', tokenA, till(cafe, 'receipts?kind=cancellation'));
    expect((cancellations.body.receipts as Json[]).map((r) => r.id)).toEqual([res.body.id]);
    const sales = await call('GET', tokenA, till(cafe, 'receipts?kind=sale'));
    expect((sales.body.receipts as Json[]).map((r) => [r.id, r.cancelledByReceiptId])).toEqual([
      [sale.id, res.body.id],
    ]);

    // Sold and cancelled on the same day: the owner sees no revenue from it.
    const overview = await call(
      'GET',
      tokenA,
      '/v1/overview?from=2026-12-01&to=2026-12-31&granularity=day',
    );
    const line = (overview.body.businessUnits as Json[]).find(
      (l) => (l.businessUnit as Json).id === cafe,
    );
    expect(line?.totals).toEqual([{ currency: 'EUR', revenue: 0, expenses: 0, result: 0 }]);
  });

  it('answers a repeated request with the same cancellation and 200', async () => {
    const { sale, session } = await aSale();
    const body = cancelBody();
    const first = await call('POST', tokenA, cancelUrl(sale.id), body, { staffSession: session });
    const retry = await call('POST', tokenA, cancelUrl(sale.id), body, { staffSession: session });
    expect([first.status, retry.status]).toEqual([201, 200]);
    expect(retry.body).toEqual({ ...first.body, repeated: true });
  });

  it('refuses a malformed request with 400, and no staff session with 403', async () => {
    const { sale, session } = await aSale();

    const noSession = await call('POST', tokenA, cancelUrl(sale.id), cancelBody());
    expect([noSession.status, noSession.body]).toEqual([403, { error: 'staff_session_not_valid' }]);

    const cases: Array<[Json, string]> = [
      [{ clientRequestId: randomUUID() }, 'invalid_body'],
      [cancelBody({ reason: '   ' }), 'invalid_body'],
      [cancelBody({ reason: 'x'.repeat(501) }), 'invalid_body'],
      [cancelBody({ reason: 7 }), 'invalid_body'],
      [cancelBody({ receiptId: sale.id }), 'invalid_body'],
      [cancelBody({ clientRequestId: 'storno-1' }), 'invalid_client_request_id'],
    ];
    for (const [payload, error] of cases) {
      const res = await call('POST', tokenA, cancelUrl(sale.id), payload, {
        staffSession: session,
      });
      expect([JSON.stringify(payload).slice(0, 60), res.status, res.body.error]).toEqual([
        JSON.stringify(payload).slice(0, 60),
        400,
        error,
      ]);
    }
    const badId = await call('POST', tokenA, cancelUrl('nope'), cancelBody(), {
      staffSession: session,
    });
    expect([badId.status, badId.body.error]).toEqual([400, 'invalid_receipt_id']);
    const badKind = await call('GET', tokenA, till(cafe, 'receipts?kind=refund'));
    expect([badKind.status, badKind.body.error]).toEqual([400, 'invalid_query']);

    // Nothing was cancelled by any of it.
    const list = await call('GET', tokenA, till(cafe, 'receipts'));
    expect((list.body.receipts as Json[]).map((r) => r.cancelledByReceiptId)).toEqual([null]);
  });

  it('refuses a cancellation by someone who does not hold cancel-receipts, with 403 and never 401', async () => {
    const { sale } = await aSale();
    const iva = await created('/v1/staff', {
      name: 'Iva',
      pin: PIN,
      oib: OIB_SECOND_WAITER,
      businessUnitIds: [cafe],
    });
    const ivaSession = String(
      (await created(`/v1/business-units/${cafe}/staff/${String(iva.id)}/sessions`, { pin: PIN }))
        .token,
    );

    const res = await call('POST', tokenA, cancelUrl(sale.id), cancelBody(), {
      staffSession: ivaSession,
    });

    expect([res.status, res.body]).toEqual([
      403,
      {
        error: 'staff_not_permitted',
        kind: 'StaffNotPermitted',
        staffMemberId: iva.id,
        permission: 'cancel-receipts',
      },
    ]);
  });

  it('refuses a cancellation that cannot be made, with 404 or 409 and the reason', async () => {
    const { sale, registerId, session } = await aSale();
    const post = (receiptId: unknown, body: Json = cancelBody()) =>
      call('POST', tokenA, cancelUrl(receiptId), body, { staffSession: session });

    const unknown = await post(MISSING_UUID);
    expect([unknown.status, unknown.body.error]).toEqual([404, 'receipt_not_found']);

    // The id of the sale itself, reused for its cancellation.
    const reused = await post(sale.id, cancelBody({ clientRequestId: sale.clientRequestId }));
    expect([reused.status, reused.body]).toEqual([
      409,
      {
        error: 'ClientRequestIdAlreadyUsed',
        kind: 'ClientRequestIdAlreadyUsed',
        receiptId: sale.id,
      },
    ]);

    await call('POST', tokenA, till(cafe, `registers/${registerId}/deactivate`), {});
    const closedRegister = await post(sale.id);
    expect([closedRegister.status, closedRegister.body.error, closedRegister.body.reason]).toEqual([
      409,
      'TillRegisterNotUsable',
      'till_register_inactive',
    ]);
    await call('POST', tokenA, till(cafe, `registers/${registerId}/reactivate`), {});

    const storno = await post(sale.id);
    expect(storno.status).toBe(201);

    const again = await post(sale.id);
    expect([again.status, again.body]).toEqual([
      409,
      {
        error: 'ReceiptAlreadyCancelled',
        kind: 'ReceiptAlreadyCancelled',
        receiptId: sale.id,
        cancelledByReceiptId: storno.body.id,
      },
    ]);

    const ofCancellation = await post(storno.body.id);
    expect([ofCancellation.status, ofCancellation.body.error]).toEqual([
      409,
      'CannotCancelACancellation',
    ]);

    // Two receipts exist: the sale and its one cancellation.
    expect((await call('GET', tokenA, till(cafe, 'receipts'))).body.receipts).toHaveLength(2);
  });

  it('is switched off with the till, and unknown to another tenant', async () => {
    const { sale, session } = await aSale();
    const foreign = await call('POST', tokenB, cancelUrl(sale.id), cancelBody(), {
      staffSession: session,
    });
    expect([foreign.status, foreign.body.error]).toEqual([404, 'business_unit_not_found']);

    const atHotel = await call(
      'POST',
      tokenA,
      till(hotel, `receipts/${String(sale.id)}/cancel`),
      cancelBody(),
      { staffSession: session },
    );
    expect([atHotel.status, atHotel.body.error]).toEqual([403, 'module_not_enabled']);
  });

  it('is the only way to take a sale out of the ledger: the manual reversal refuses', async () => {
    const { sale } = await aSale();
    const reverseUrl = `/v1/transactions/${String(sale.transactionId)}/reverse`;

    const byHand = await call('POST', tokenA, reverseUrl, { reason: 'trying' });
    expect([byHand.status, byHand.body]).toEqual([
      409,
      {
        error: 'TransactionOwnedByModule',
        kind: 'TransactionOwnedByModule',
        transactionId: sale.transactionId,
        sourceModule: 'till',
      },
    ]);
    // A client cannot name the module itself.
    const pretending = await call('POST', tokenA, reverseUrl, { onBehalfOfModule: 'till' });
    expect([pretending.status, pretending.body.error]).toEqual([400, 'invalid_body']);

    const entry = await call('GET', tokenA, `/v1/transactions/${String(sale.transactionId)}`);
    expect(entry.body).toMatchObject({ status: 'posted', reversedByTransactionId: null });
  });
});

describe('till shifts over HTTP', () => {
  const shiftsOf = (registerId: string, rest = '') =>
    till(cafe, `registers/${registerId}/shifts${rest}`);

  it('counts a drawer in, sells in the shift, and counts it out', async () => {
    const { registerId, session } = await openTill({ shift: 'none' });

    // Nothing sells before the drawer is counted in.
    const early = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: session,
    });
    expect([early.status, early.body]).toEqual([
      409,
      { error: 'NoOpenShift', kind: 'NoOpenShift', tillRegisterId: registerId },
    ]);
    const none = await call('GET', tokenA, shiftsOf(registerId, '/current'));
    expect([none.status, none.body.error]).toEqual([404, 'no_open_shift']);

    const opened = await call(
      'POST',
      tokenA,
      shiftsOf(registerId),
      { openingFloat: 5000 },
      { staffSession: session },
    );
    expect(opened.status).toBe(201);
    expect(opened.body).toMatchObject({
      businessUnitId: cafe,
      tillRegisterId: registerId,
      status: 'open',
      currency: 'EUR',
      openedAt: NOW.toISOString(),
      openedBy: { staffMemberId: waiter, name: 'Ana' },
      openingFloat: 5000,
      closing: null,
      totals: { saleCount: 0, cancellationCount: 0, total: 0, expectedCash: 5000 },
    });
    const shiftId = String(opened.body.id);

    const twice = await call(
      'POST',
      tokenA,
      shiftsOf(registerId),
      { openingFloat: 0 },
      { staffSession: session },
    );
    expect([twice.status, twice.body]).toEqual([
      409,
      {
        error: 'TillShiftAlreadyOpen',
        kind: 'TillShiftAlreadyOpen',
        tillRegisterId: registerId,
        shiftId,
      },
    ]);

    // 3.60 in cash, 1.80 by card, and the card sale cancelled.
    const cashSale = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: session,
    });
    expect([cashSale.status, cashSale.body.shiftId]).toEqual([201, shiftId]);
    const cardSale = await call(
      'POST',
      tokenA,
      till(cafe, 'receipts'),
      saleBody(registerId, {
        paymentMethod: 'card',
        lines: [{ articleId: espresso, quantity: 1 }],
      }),
      { staffSession: session },
    );
    await call(
      'POST',
      tokenA,
      till(cafe, `receipts/${String(cardSale.body.id)}/cancel`),
      { reason: 'card declined', clientRequestId: randomUUID() },
      { staffSession: session },
    );

    const current = await call('GET', tokenA, shiftsOf(registerId, '/current'));
    expect(current.status).toBe(200);
    expect(current.body).toMatchObject({
      id: shiftId,
      status: 'open',
      totals: {
        saleCount: 2,
        cancellationCount: 1,
        total: 360,
        totalNet: 282,
        totalVat: 70,
        totalConsumptionTax: 8,
        byPaymentMethod: [
          { paymentMethod: 'cash', total: 360 },
          { paymentMethod: 'card', total: 0 },
        ],
        taxes: [
          {
            vatRateBp: 2500,
            consumptionTaxRateBp: 300,
            gross: 360,
            net: 282,
            vat: 70,
            consumptionTax: 8,
          },
        ],
        byStaffMember: [
          { staffMemberId: waiter, name: 'Ana', saleCount: 2, cancellationCount: 1, total: 360 },
        ],
        expectedCash: 5360,
      },
    });

    const byShift = await call('GET', tokenA, till(cafe, `receipts?shiftId=${shiftId}`));
    expect(byShift.body.receipts).toHaveLength(3);

    // A count that is 0.60 short needs a note.
    const closeUrl = till(cafe, `shifts/${shiftId}/close`);
    const short = await call(
      'POST',
      tokenA,
      closeUrl,
      { countedCash: 5300 },
      { staffSession: session },
    );
    expect([short.status, short.body]).toEqual([
      409,
      {
        error: 'NoteRequiredForDifference',
        kind: 'NoteRequiredForDifference',
        shiftId,
        currency: 'EUR',
        expectedCash: 5360,
        countedCash: 5300,
      },
    ]);
    const closed = await call(
      'POST',
      tokenA,
      closeUrl,
      { countedCash: 5300, note: '  paid the baker 0.60  ' },
      { staffSession: session },
    );
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({
      id: shiftId,
      status: 'closed',
      closing: {
        at: NOW.toISOString(),
        by: { staffMemberId: waiter, name: 'Ana' },
        expectedCash: 5360,
        countedCash: 5300,
        difference: -60,
        note: 'paid the baker 0.60',
      },
      totals: { saleCount: 2, cancellationCount: 1, expectedCash: 5360 },
    });

    // Closed: nothing sells, the shift cannot be closed again, and it reads as it was closed.
    const late = await call('POST', tokenA, till(cafe, 'receipts'), saleBody(registerId), {
      staffSession: session,
    });
    expect([late.status, late.body.error]).toEqual([409, 'NoOpenShift']);
    const again = await call(
      'POST',
      tokenA,
      closeUrl,
      { countedCash: 5360 },
      { staffSession: session },
    );
    expect([again.status, again.body]).toEqual([
      409,
      {
        error: 'TillShiftAlreadyClosed',
        kind: 'TillShiftAlreadyClosed',
        shiftId,
        closedAt: NOW.toISOString(),
      },
    ]);
    const read = await call('GET', tokenA, till(cafe, `shifts/${shiftId}`));
    expect([read.status, read.body]).toEqual([200, closed.body]);
    expect((await call('GET', tokenA, shiftsOf(registerId, '/current'))).status).toBe(404);

    const list = await call('GET', tokenA, till(cafe, 'shifts'));
    const { totals: _totals, ...header } = closed.body;
    expect([list.status, list.body]).toEqual([200, { shifts: [header], nextCursor: null }]);
    expect(
      ((await call('GET', tokenA, till(cafe, 'shifts?status=open'))).body.shifts as Json[]).length,
    ).toBe(0);
    expect(
      (
        (await call('GET', tokenA, till(cafe, `shifts?status=closed&tillRegisterId=${registerId}`)))
          .body.shifts as Json[]
      ).map((s) => s.id),
    ).toEqual([shiftId]);
  });

  it('refuses malformed and unknown input with distinct answers, and nobody logged in with 403', async () => {
    const { registerId, session, shiftId } = await openTill();
    const closeUrl = till(cafe, `shifts/${String(shiftId)}/close`);

    const noSession = await call('POST', tokenA, closeUrl, { countedCash: 5000 });
    expect([noSession.status, noSession.body]).toEqual([403, { error: 'staff_session_not_valid' }]);
    const noSessionOpen = await call('POST', tokenA, shiftsOf(registerId), { openingFloat: 0 });
    expect(noSessionOpen.status).toBe(403);

    const cases: Array<['POST' | 'GET', string, Json | undefined, number, string]> = [
      ['POST', shiftsOf(registerId), {}, 400, 'invalid_body'],
      ['POST', shiftsOf(registerId), { openingFloat: -1 }, 400, 'invalid_body'],
      ['POST', shiftsOf(registerId), { openingFloat: '50' }, 400, 'invalid_body'],
      ['POST', shiftsOf(registerId), { openingFloat: 12.5 }, 400, 'invalid_body'],
      ['POST', shiftsOf(registerId), { openingFloat: 0, currency: 'USD' }, 400, 'invalid_body'],
      ['POST', shiftsOf('nope'), { openingFloat: 0 }, 400, 'invalid_till_register_id'],
      ['POST', shiftsOf(MISSING_UUID), { openingFloat: 0 }, 404, 'till_register_not_found'],
      ['GET', shiftsOf(MISSING_UUID, '/current'), undefined, 404, 'till_register_not_found'],
      ['POST', closeUrl, {}, 400, 'invalid_body'],
      ['POST', closeUrl, { countedCash: -1 }, 400, 'invalid_body'],
      ['POST', closeUrl, { countedCash: 5000, note: '   ' }, 400, 'invalid_body'],
      ['POST', closeUrl, { countedCash: 5000, note: 'x'.repeat(501) }, 400, 'invalid_body'],
      ['POST', closeUrl, { countedCash: 5000, expectedCash: 5000 }, 400, 'invalid_body'],
      ['POST', till(cafe, 'shifts/nope/close'), { countedCash: 0 }, 400, 'invalid_till_shift_id'],
      [
        'POST',
        till(cafe, `shifts/${MISSING_UUID}/close`),
        { countedCash: 0 },
        404,
        'till_shift_not_found',
      ],
      ['GET', till(cafe, `shifts/${MISSING_UUID}`), undefined, 404, 'till_shift_not_found'],
      ['GET', till(cafe, 'shifts/nope'), undefined, 400, 'invalid_till_shift_id'],
      ['GET', till(cafe, 'shifts?status=paused'), undefined, 400, 'invalid_query'],
      ['GET', till(cafe, 'shifts?tillRegisterId=nope'), undefined, 400, 'invalid_till_register_id'],
      ['GET', till(cafe, 'shifts?cursor=nope'), undefined, 400, 'invalid_cursor'],
      ['GET', till(cafe, 'receipts?shiftId=nope'), undefined, 400, 'invalid_till_shift_id'],
    ];
    for (const [method, url, payload, status, error] of cases) {
      const res = await call(method, tokenA, url, payload, { staffSession: session });
      expect([
        method,
        url,
        JSON.stringify(payload)?.slice(0, 50),
        res.status,
        res.body.error,
      ]).toEqual([method, url, JSON.stringify(payload)?.slice(0, 50), status, error]);
    }

    // The shift is still open and untouched.
    const current = await call('GET', tokenA, shiftsOf(registerId, '/current'));
    expect(current.body).toMatchObject({ id: shiftId, status: 'open', openingFloat: 5000 });
  });

  it('is unknown to another tenant, and there is no way to change or delete a shift', async () => {
    const { shiftId, session } = await openTill();
    const url = till(cafe, `shifts/${String(shiftId)}`);

    const foreign = await call('GET', tokenB, url);
    expect([foreign.status, foreign.body.error]).toEqual([404, 'business_unit_not_found']);
    const foreignClose = await call(
      'POST',
      tokenB,
      `${url}/close`,
      { countedCash: 0 },
      {
        staffSession: session,
      },
    );
    expect(foreignClose.status).toBe(404);

    expect((await call('PATCH', tokenA, url, { openingFloat: 1 })).status).toBe(404);
    expect((await call('DELETE', tokenA, url)).status).toBe(404);
  });
});

describe('cash movements over HTTP', () => {
  const movementBody = (overrides: Json = {}): Json => ({
    kind: 'to_safe',
    amount: 2000,
    clientRequestId: randomUUID(),
    ...overrides,
  });
  const currentTotals = async (registerId: string): Promise<Json> =>
    (await call('GET', tokenA, till(cafe, `registers/${registerId}/shifts/current`))).body
      .totals as Json;

  it('records cash taken to the safe and cash paid out, and takes a wrong one back', async () => {
    const { registerId, session, shiftId } = await openTill();
    const recordUrl = till(cafe, `registers/${registerId}/cash-movements`);
    const post = (url: string, body: Json) =>
      call('POST', tokenA, url, body, { staffSession: session });

    // The settings carry the two accounts the movements are booked to.
    expect((await call('GET', tokenA, till(cafe, 'settings'))).body).toMatchObject({
      safeAccountId: accounts.safe,
      paidOutAccountId: accounts.paidOut,
    });

    const toSafe = await post(recordUrl, movementBody());
    expect(toSafe.status).toBe(201);
    expect(toSafe.body).toMatchObject({
      businessUnitId: cafe,
      tillRegisterId: registerId,
      shiftId,
      kind: 'to_safe',
      currency: 'EUR',
      amount: 2000,
      description: null,
      occurredAt: NOW.toISOString(),
      by: { staffMemberId: waiter, name: 'Ana' },
      reversesMovementId: null,
      reversalReason: null,
      reversedByMovementId: null,
      repeated: false,
    });

    // 60.00 typed for a payout of 6.00.
    const payoutBody = movementBody({
      kind: 'paid_out',
      amount: 6000,
      description: '  window cleaner  ',
    });
    const payout = await post(recordUrl, payoutBody);
    expect([payout.status, payout.body.kind, payout.body.amount, payout.body.description]).toEqual([
      201,
      'paid_out',
      6000,
      'window cleaner',
    ]);
    const retry = await post(recordUrl, payoutBody);
    expect([retry.status, retry.body]).toEqual([200, { ...payout.body, repeated: true }]);

    expect(await currentTotals(registerId)).toMatchObject({
      cashMovements: [
        { kind: 'to_safe', count: 1, total: 2000 },
        { kind: 'from_safe', count: 0, total: 0 },
        { kind: 'paid_out', count: 1, total: 6000 },
      ],
      // 50.00 - 20.00 - 60.00
      expectedCash: -3000,
    });

    // The owner sees the payout as the cafe's expense; the cash in the safe not at all.
    const overviewOfCafe = async (): Promise<unknown> => {
      const overview = await call(
        'GET',
        tokenA,
        '/v1/overview?from=2026-12-01&to=2026-12-31&granularity=day',
      );
      return (overview.body.businessUnits as Json[]).find(
        (l) => (l.businessUnit as Json).id === cafe,
      )?.totals;
    };
    expect(await overviewOfCafe()).toEqual([
      { currency: 'EUR', revenue: 0, expenses: 6000, result: -6000 },
    ]);

    // Take the wrong payout back and record the right one.
    const reverseUrl = till(cafe, `cash-movements/${String(payout.body.id)}/reverse`);
    const reverseBody = { reason: ' 60.00 typed for 6.00 ', clientRequestId: randomUUID() };
    const undone = await post(reverseUrl, reverseBody);
    expect(undone.status).toBe(201);
    expect(undone.body).toMatchObject({
      shiftId,
      kind: 'paid_out',
      amount: -6000,
      description: 'window cleaner',
      reversesMovementId: payout.body.id,
      reversalReason: '60.00 typed for 6.00',
      repeated: false,
    });
    const undoneAgain = await post(reverseUrl, reverseBody);
    expect([undoneAgain.status, undoneAgain.body.repeated]).toEqual([200, true]);
    await post(
      recordUrl,
      movementBody({ kind: 'paid_out', amount: 600, description: 'window cleaner' }),
    );

    expect(await currentTotals(registerId)).toMatchObject({
      cashMovements: [
        { kind: 'to_safe', count: 1, total: 2000 },
        { kind: 'from_safe', count: 0, total: 0 },
        { kind: 'paid_out', count: 1, total: 600 },
      ],
      expectedCash: 2400,
    });
    expect(await overviewOfCafe()).toEqual([
      { currency: 'EUR', revenue: 0, expenses: 600, result: -600 },
    ]);

    // Four records: three movements and one reversal.
    const list = await call('GET', tokenA, till(cafe, `cash-movements?shiftId=${String(shiftId)}`));
    const listed = list.body.cashMovements as Json[];
    expect(listed).toHaveLength(4);
    expect(listed.find((m) => m.id === payout.body.id)?.reversedByMovementId).toBe(undone.body.id);
    const payouts = await call('GET', tokenA, till(cafe, 'cash-movements?kind=paid_out'));
    expect((payouts.body.cashMovements as Json[]).map((m) => m.amount).sort()).toEqual(
      [-6000, 600, 6000].sort(),
    );

    // An honest count now closes the shift without a note.
    const closed = await post(till(cafe, `shifts/${String(shiftId)}/close`), { countedCash: 2400 });
    expect([closed.status, (closed.body.closing as Json).difference]).toEqual([200, 0]);
  });

  it('refuses malformed and unknown input with distinct answers, and nobody logged in with 403', async () => {
    const { registerId, session } = await openTill();
    const recordUrl = till(cafe, `registers/${registerId}/cash-movements`);
    const reverseOf = (id: string) => till(cafe, `cash-movements/${id}/reverse`);
    const reason = { reason: 'typo', clientRequestId: randomUUID() };

    const noSession = await call('POST', tokenA, recordUrl, movementBody());
    expect([noSession.status, noSession.body]).toEqual([403, { error: 'staff_session_not_valid' }]);

    const cases: Array<['POST' | 'GET', string, Json | undefined, number, string]> = [
      ['POST', recordUrl, movementBody({ amount: 0 }), 400, 'invalid_body'],
      ['POST', recordUrl, movementBody({ amount: -5 }), 400, 'invalid_body'],
      ['POST', recordUrl, movementBody({ amount: 12.5 }), 400, 'invalid_body'],
      ['POST', recordUrl, movementBody({ kind: 'tip' }), 400, 'invalid_body'],
      ['POST', recordUrl, movementBody({ description: '   ' }), 400, 'invalid_body'],
      ['POST', recordUrl, movementBody({ currency: 'USD' }), 400, 'invalid_body'],
      ['POST', recordUrl, { kind: 'to_safe', amount: 1 }, 400, 'invalid_body'],
      [
        'POST',
        recordUrl,
        movementBody({ clientRequestId: 'm-1' }),
        400,
        'invalid_client_request_id',
      ],
      // A payout says what it was for.
      ['POST', recordUrl, movementBody({ kind: 'paid_out' }), 400, 'description_required'],
      [
        'POST',
        till(cafe, 'registers/nope/cash-movements'),
        movementBody(),
        400,
        'invalid_till_register_id',
      ],
      [
        'POST',
        till(cafe, `registers/${MISSING_UUID}/cash-movements`),
        movementBody(),
        404,
        'till_register_not_found',
      ],
      ['POST', reverseOf('nope'), reason, 400, 'invalid_cash_movement_id'],
      ['POST', reverseOf(MISSING_UUID), reason, 404, 'cash_movement_not_found'],
      ['POST', reverseOf(MISSING_UUID), { clientRequestId: randomUUID() }, 400, 'invalid_body'],
      ['GET', till(cafe, 'cash-movements?kind=tip'), undefined, 400, 'invalid_query'],
      ['GET', till(cafe, 'cash-movements?shiftId=nope'), undefined, 400, 'invalid_till_shift_id'],
      [
        'GET',
        till(cafe, 'cash-movements?tillRegisterId=nope'),
        undefined,
        400,
        'invalid_till_register_id',
      ],
      ['GET', till(cafe, 'cash-movements?cursor=nope'), undefined, 400, 'invalid_cursor'],
    ];
    for (const [method, url, payload, status, error] of cases) {
      const res = await call(method, tokenA, url, payload, { staffSession: session });
      expect([
        method,
        url,
        JSON.stringify(payload)?.slice(0, 60),
        res.status,
        res.body.error,
      ]).toEqual([method, url, JSON.stringify(payload)?.slice(0, 60), status, error]);
    }
    expect((await call('GET', tokenA, till(cafe, 'cash-movements'))).body.cashMovements).toEqual(
      [],
    );
  });

  it('refuses a movement that cannot be made, with 409 and the reason', async () => {
    const { registerId, session, shiftId } = await openTill();
    const recordUrl = till(cafe, `registers/${registerId}/cash-movements`);
    const post = (url: string, body: Json) =>
      call('POST', tokenA, url, body, { staffSession: session });
    const reverseOf = (id: unknown) => till(cafe, `cash-movements/${String(id)}/reverse`);
    const reason = (): Json => ({ reason: 'typo', clientRequestId: randomUUID() });

    const movement = await post(recordUrl, movementBody());
    const undone = await post(reverseOf(movement.body.id), reason());
    expect(undone.status).toBe(201);

    const again = await post(reverseOf(movement.body.id), reason());
    expect([again.status, again.body]).toEqual([
      409,
      {
        error: 'CashMovementAlreadyReversed',
        kind: 'CashMovementAlreadyReversed',
        movementId: movement.body.id,
        reversedByMovementId: undone.body.id,
      },
    ]);
    const ofReversal = await post(reverseOf(undone.body.id), reason());
    expect([ofReversal.status, ofReversal.body.error]).toEqual([409, 'CannotReverseAReversal']);
    const reused = await post(
      recordUrl,
      movementBody({ clientRequestId: undone.body.clientRequestId }),
    );
    expect([reused.status, reused.body.error]).toEqual([409, 'ClientRequestIdAlreadyUsed']);

    // Settings without the safe account: that kind is refused, a payout is not.
    const noSafe = await call(
      'PUT',
      tokenA,
      till(cafe, 'settings'),
      settingsBody({ safeAccountId: null }),
    );
    expect([noSafe.status, noSafe.body.safeAccountId]).toEqual([200, null]);
    const unbookable = await post(recordUrl, movementBody());
    expect([unbookable.status, unbookable.body]).toEqual([
      409,
      {
        error: 'CashMovementAccountNotSet',
        kind: 'CashMovementAccountNotSet',
        movementKind: 'to_safe',
        role: 'safe',
      },
    ]);
    const payout = await post(
      recordUrl,
      movementBody({ kind: 'paid_out', amount: 100, description: 'ice' }),
    );
    expect(payout.status).toBe(201);

    // The accounts are checked when the settings are saved.
    const wrongType = await call(
      'PUT',
      tokenA,
      till(cafe, 'settings'),
      settingsBody({ paidOutAccountId: accounts.safe }),
    );
    expect([wrongType.status, wrongType.body]).toMatchObject([
      409,
      { error: 'TillAccountWrongType', role: 'paidOut', expected: 'expense', actual: 'asset' },
    ]);
    const badId = await call(
      'PUT',
      tokenA,
      till(cafe, 'settings'),
      settingsBody({ safeAccountId: 'nope' }),
    );
    expect([badId.status, badId.body.error, badId.body.field]).toEqual([
      400,
      'invalid_account_id',
      'safeAccountId',
    ]);

    // Once the shift is closed: no movement, and no taking one back.
    const closed = await post(till(cafe, `shifts/${String(shiftId)}/close`), { countedCash: 4900 });
    expect(closed.status).toBe(200);
    const late = await post(
      recordUrl,
      movementBody({ kind: 'paid_out', amount: 1, description: 'x' }),
    );
    expect([late.status, late.body.error]).toEqual([409, 'NoOpenShift']);
    const lateUndo = await post(reverseOf(payout.body.id), reason());
    expect([lateUndo.status, lateUndo.body]).toEqual([
      409,
      {
        error: 'CashMovementShiftClosed',
        kind: 'CashMovementShiftClosed',
        movementId: payout.body.id,
        shiftId,
      },
    ]);
  });

  it('is unknown to another tenant, and a movement cannot be changed or deleted', async () => {
    const { registerId, session } = await openTill();
    const movement = await call(
      'POST',
      tokenA,
      till(cafe, `registers/${registerId}/cash-movements`),
      movementBody(),
      { staffSession: session },
    );
    const foreign = await call('GET', tokenB, till(cafe, 'cash-movements'));
    expect([foreign.status, foreign.body.error]).toEqual([404, 'business_unit_not_found']);

    const url = till(cafe, `cash-movements/${String(movement.body.id)}`);
    expect((await call('PATCH', tokenA, url, { amount: 1 })).status).toBe(404);
    expect((await call('DELETE', tokenA, url)).status).toBe(404);
  });
});
