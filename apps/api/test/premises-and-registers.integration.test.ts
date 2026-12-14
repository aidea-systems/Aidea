import { type Database, tenants, userTenantAccess } from '@bi/db';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

const TENANT_A = '00000000-0000-0000-0000-00000000ae01';
const TENANT_B = '00000000-0000-0000-0000-00000000ae02';
const USER_A = '00000000-0000-0000-0000-0000000ae0a1';
const USER_B = '00000000-0000-0000-0000-0000000ae0a2';

const OIB_RAW_A = '18683136487';
const MISSING_UUID = '00000000-0000-0000-0000-0000000000aa';
const ADDRESS = { street: 'Ilica 1', postalCode: '10000', city: 'Zagreb', country: 'HR' };

let app: FastifyInstance;
let serviceDb: Database;
let superuserDb: Database;
let tokenA: string;
let tokenB: string;
let legalEntityId: string;

async function cleanupTestData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    for (const table of [
      'cash_registers',
      'business_premises',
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

type Json = Record<string, unknown>;

async function call(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  token: string,
  url: string,
  payload?: Json,
): Promise<{ status: number; body: Json }> {
  const res = await app.inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${token}`,
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  return { status: res.statusCode, body: res.json() as Json };
}

async function created(token: string, url: string, payload: Json): Promise<Json> {
  const res = await call('POST', token, url, payload);
  if (res.status !== 201) {
    throw new Error(`fixture POST ${url} answered ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

function premisesBody(overrides: Json = {}): Json {
  return {
    legalEntityId,
    code: 'POSL1',
    name: 'Caffe bar Centar',
    address: ADDRESS,
    ...overrides,
  };
}

function registerBody(businessPremisesId: unknown, overrides: Json = {}): Json {
  return { businessPremisesId, code: '1', name: 'Šank', currency: 'EUR', ...overrides };
}

async function account(code: string, extra: Json = {}): Promise<string> {
  const body = await created(tokenA, '/v1/accounts', {
    legalEntityId,
    code,
    name: `Account ${code}`,
    accountType: 'asset',
    ...extra,
  });
  return String(body.id);
}

async function expectStatus(
  method: 'POST' | 'PATCH',
  url: string,
  cases: Array<[Json, number, string]>,
): Promise<void> {
  for (const [payload, status, error] of cases) {
    const res = await call(method, tokenA, url, payload);
    expect([JSON.stringify(payload), res.status, res.body.error]).toEqual([
      JSON.stringify(payload),
      status,
      error,
    ]);
  }
}

beforeAll(async () => {
  ({ app, serviceDb, superuserDb } = await buildTestApp());

  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'Premises Test Tenant A' },
      { id: TENANT_B, name: 'Premises Test Tenant B' },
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
  tokenA = await signTestJwt(USER_A);
  tokenB = await signTestJwt(USER_B);
});

afterAll(async () => {
  await cleanupTestData(superuserDb);
  await app.close();
});

beforeEach(async () => {
  await cleanupTestData(superuserDb);
  const le = await created(tokenA, '/v1/legal-entities', {
    name: 'Premises API Co',
    oib: OIB_RAW_A,
  });
  legalEntityId = String(le.id);
});

describe('/v1/business-premises', () => {
  it('creates a premises, trims what a person typed and serves it back', async () => {
    const res = await call(
      'POST',
      tokenA,
      '/v1/business-premises',
      premisesBody({
        code: ' POSL1 ',
        name: '  Caffe bar Centar ',
        address: { ...ADDRESS, street: ' Ilica 1 ' },
      }),
    );
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      tenantId: TENANT_A,
      legalEntityId,
      code: 'POSL1',
      name: 'Caffe bar Centar',
      address: ADDRESS,
      isActive: true,
      deactivatedAt: null,
    });

    const fetched = await call('GET', tokenA, `/v1/business-premises/${String(res.body.id)}`);
    expect(fetched.body).toEqual(res.body);
  });

  it('refuses malformed, unknown and duplicate input with distinct answers', async () => {
    await created(tokenA, '/v1/business-premises', premisesBody());
    const { street: _street, ...addressWithoutStreet } = ADDRESS;

    await expectStatus('POST', '/v1/business-premises', [
      [premisesBody({ address: undefined }), 400, 'invalid_body'],
      [premisesBody({ address: addressWithoutStreet }), 400, 'invalid_body'],
      [premisesBody({ address: { ...ADDRESS, country: 'hr' } }), 400, 'invalid_body'],
      [premisesBody({ name: '  ' }), 400, 'invalid_body'],
      [premisesBody({ isActive: false }), 400, 'invalid_body'],
      [premisesBody({ code: 'POSL-1' }), 400, 'invalid_business_premises_code'],
      [premisesBody({ code: 'A'.repeat(21) }), 400, 'invalid_business_premises_code'],
      [premisesBody({ legalEntityId: 'nope' }), 400, 'invalid_legal_entity_id'],
      [premisesBody({ legalEntityId: MISSING_UUID, code: 'P2' }), 404, 'legal_entity_not_found'],
      [premisesBody({ code: 'posl1' }), 409, 'BusinessPremisesCodeAlreadyExists'],
    ]);
  });

  it('edits the name and the address, but never the code', async () => {
    const premises = await created(tokenA, '/v1/business-premises', premisesBody());
    const url = `/v1/business-premises/${String(premises.id)}`;
    const newAddress = { street: 'Vlaška 5', postalCode: '10000', city: 'Zagreb', country: 'HR' };

    const res = await call('PATCH', tokenA, url, { name: 'Centar', address: newAddress });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Centar', address: newAddress, code: 'POSL1' });

    const noop = await call('PATCH', tokenA, url, {});
    expect(noop.body).toEqual(res.body);

    await expectStatus('PATCH', url, [
      [{ code: 'POSL2' }, 400, 'invalid_body'],
      [{ legalEntityId: MISSING_UUID }, 400, 'invalid_body'],
      [{ address: { street: 'Samo ulica' } }, 400, 'invalid_body'],
    ]);
    await expectStatus('PATCH', `/v1/business-premises/${MISSING_UUID}`, [
      [{ name: 'x' }, 404, 'business_premises_not_found'],
    ]);
    await expectStatus('PATCH', '/v1/business-premises/nope', [
      [{ name: 'x' }, 400, 'invalid_business_premises_id'],
    ]);
  });

  it('deactivates and reactivates, and refuses edits while inactive', async () => {
    const premises = await created(tokenA, '/v1/business-premises', premisesBody());
    const url = `/v1/business-premises/${String(premises.id)}`;

    const off = await call('POST', tokenA, `${url}/deactivate`, { reason: 'winter' });
    expect([off.status, off.body.isActive]).toEqual([200, false]);

    await expectStatus('PATCH', url, [
      [{ name: 'x' }, 409, 'CannotUpdateInactiveBusinessPremises'],
    ]);

    const on = await call('POST', tokenA, `${url}/reactivate`, {});
    expect(on.body).toMatchObject({ isActive: true, deactivatedAt: null });

    const unknown = await call(
      'POST',
      tokenA,
      `/v1/business-premises/${MISSING_UUID}/deactivate`,
      {},
    );
    expect([unknown.status, unknown.body.error]).toEqual([404, 'business_premises_not_found']);
  });

  it('lists by name, hides inactive premises by default and pages', async () => {
    const b = await created(
      tokenA,
      '/v1/business-premises',
      premisesBody({ code: 'P2', name: 'Bar' }),
    );
    const a = await created(
      tokenA,
      '/v1/business-premises',
      premisesBody({ code: 'P1', name: 'Aperitiv' }),
    );
    const closed = await created(
      tokenA,
      '/v1/business-premises',
      premisesBody({ code: 'P3', name: 'Zatvoreno' }),
    );
    await call('POST', tokenA, `/v1/business-premises/${String(closed.id)}/deactivate`, {});

    const ids = async (query: string): Promise<unknown[]> => {
      const res = await call('GET', tokenA, `/v1/business-premises${query}`);
      expect(res.status).toBe(200);
      return (res.body.businessPremises as Json[]).map((p) => p.id);
    };
    expect(await ids('')).toEqual([a.id, b.id]);
    expect(await ids('?includeInactive=true')).toEqual([a.id, b.id, closed.id]);
    expect(await ids(`?legalEntityId=${MISSING_UUID}`)).toEqual([]);

    const pageOne = await call('GET', tokenA, '/v1/business-premises?limit=1');
    const pageTwo = await call(
      'GET',
      tokenA,
      `/v1/business-premises?limit=1&cursor=${String(pageOne.body.nextCursor)}`,
    );
    expect((pageTwo.body.businessPremises as Json[]).map((p) => p.id)).toEqual([b.id]);
    expect(pageTwo.body.nextCursor).toBeNull();

    const bad = await call('GET', tokenA, '/v1/business-premises?cursor=not-a-cursor');
    expect([bad.status, bad.body.error]).toEqual([400, 'invalid_cursor']);
  });
});

describe('/v1/cash-registers', () => {
  let premisesId: string;

  beforeEach(async () => {
    const premises = await created(tokenA, '/v1/business-premises', premisesBody());
    premisesId = String(premises.id);
  });

  it('creates a register in a premises and takes the legal entity from it', async () => {
    const cash = await account('1000');
    const res = await call(
      'POST',
      tokenA,
      '/v1/cash-registers',
      registerBody(premisesId, { name: '  Šank ', linkedAccountId: cash }),
    );
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      tenantId: TENANT_A,
      legalEntityId,
      businessPremisesId: premisesId,
      code: '1',
      name: 'Šank',
      currency: 'EUR',
      linkedAccountId: cash,
      isActive: true,
    });

    const fetched = await call('GET', tokenA, `/v1/cash-registers/${String(res.body.id)}`);
    expect(fetched.body).toEqual(res.body);

    const unlinked = await created(
      tokenA,
      '/v1/cash-registers',
      registerBody(premisesId, { code: '2', name: 'Terasa' }),
    );
    expect(unlinked.linkedAccountId).toBeNull();
  });

  it('refuses malformed, unknown and conflicting input with distinct answers', async () => {
    await created(tokenA, '/v1/cash-registers', registerBody(premisesId));
    const usdAccount = await account('1001', { currency: 'USD' });

    await expectStatus('POST', '/v1/cash-registers', [
      [registerBody(premisesId, { code: 2 }), 400, 'invalid_body'], // a string of digits, not a number
      [registerBody(premisesId, { currency: 'XXX' }), 400, 'invalid_body'],
      [registerBody(premisesId, { legalEntityId }), 400, 'invalid_body'], // taken from the premises
      [registerBody(premisesId, { name: '' }), 400, 'invalid_body'],
      [registerBody(premisesId, { code: '01' }), 400, 'invalid_cash_register_code'],
      [registerBody(premisesId, { code: 'A1' }), 400, 'invalid_cash_register_code'],
      [registerBody('nope'), 400, 'invalid_business_premises_id'],
      [
        registerBody(premisesId, { code: '2', linkedAccountId: 'nope' }),
        400,
        'invalid_linked_account_id',
      ],
      [registerBody(MISSING_UUID), 404, 'business_premises_not_found'],
      [
        registerBody(premisesId, { code: '2', linkedAccountId: MISSING_UUID }),
        404,
        'account_not_found',
      ],
      [registerBody(premisesId), 409, 'CashRegisterCodeAlreadyExists'],
      [
        registerBody(premisesId, { code: '2', linkedAccountId: usdAccount }),
        409,
        'LinkedAccountCurrencyMismatch',
      ],
    ]);

    await call('POST', tokenA, `/v1/business-premises/${premisesId}/deactivate`, {});
    await expectStatus('POST', '/v1/cash-registers', [
      [registerBody(premisesId, { code: '3' }), 409, 'BusinessPremisesInactive'],
    ]);
  });

  it('edits the name and the linked account, but nothing that identifies the register', async () => {
    const cash = await account('1000');
    const register = await created(tokenA, '/v1/cash-registers', registerBody(premisesId));
    const url = `/v1/cash-registers/${String(register.id)}`;

    const linked = await call('PATCH', tokenA, url, { name: 'Glavni šank', linkedAccountId: cash });
    expect(linked.status).toBe(200);
    expect(linked.body).toMatchObject({ name: 'Glavni šank', linkedAccountId: cash, code: '1' });

    const renamed = await call('PATCH', tokenA, url, { name: 'Šank' });
    expect(renamed.body.linkedAccountId).toBe(cash);

    const unlinked = await call('PATCH', tokenA, url, { linkedAccountId: null });
    expect(unlinked.body.linkedAccountId).toBeNull();

    await expectStatus('PATCH', url, [
      [{ code: '2' }, 400, 'invalid_body'],
      [{ currency: 'USD' }, 400, 'invalid_body'],
      [{ businessPremisesId: MISSING_UUID }, 400, 'invalid_body'],
      [{ linkedAccountId: 'nope' }, 400, 'invalid_linked_account_id'],
      [{ linkedAccountId: MISSING_UUID }, 404, 'account_not_found'],
    ]);
    await expectStatus('PATCH', `/v1/cash-registers/${MISSING_UUID}`, [
      [{ name: 'x' }, 404, 'cash_register_not_found'],
    ]);
  });

  it('deactivates and reactivates, and refuses edits while inactive', async () => {
    const register = await created(tokenA, '/v1/cash-registers', registerBody(premisesId));
    const url = `/v1/cash-registers/${String(register.id)}`;

    const off = await call('POST', tokenA, `${url}/deactivate`, { reason: 'broken' });
    expect([off.status, off.body.isActive]).toEqual([200, false]);

    await expectStatus('PATCH', url, [[{ name: 'x' }, 409, 'CannotUpdateInactiveCashRegister']]);

    const on = await call('POST', tokenA, `${url}/reactivate`, { reason: 'repaired' });
    expect(on.body).toMatchObject({ isActive: true, deactivatedAt: null });
    expect((on.body.metadata as Json).lifecycle_history).toMatchObject([
      { event: 'deactivate', reason: 'broken' },
      { event: 'reactivate', reason: 'repaired' },
    ]);
  });

  it('lists the registers of a premises', async () => {
    const other = await created(
      tokenA,
      '/v1/business-premises',
      premisesBody({ code: 'P2', name: 'Drugi' }),
    );
    const bar = await created(tokenA, '/v1/cash-registers', registerBody(premisesId));
    const terrace = await created(
      tokenA,
      '/v1/cash-registers',
      registerBody(premisesId, { code: '2', name: 'Terasa' }),
    );
    const elsewhere = await created(tokenA, '/v1/cash-registers', registerBody(other.id));
    await call('POST', tokenA, `/v1/cash-registers/${String(terrace.id)}/deactivate`, {});

    const ids = async (query: string): Promise<unknown[]> => {
      const res = await call('GET', tokenA, `/v1/cash-registers${query}`);
      expect(res.status).toBe(200);
      return (res.body.cashRegisters as Json[]).map((r) => r.id);
    };
    expect(await ids(`?businessPremisesId=${premisesId}`)).toEqual([bar.id]);
    expect(await ids(`?businessPremisesId=${premisesId}&includeInactive=true`)).toEqual([
      bar.id,
      terrace.id,
    ]);
    expect(await ids(`?businessPremisesId=${String(other.id)}`)).toEqual([elsewhere.id]);
    expect(await ids(`?legalEntityId=${legalEntityId}`)).toHaveLength(2);

    const bad = await call('GET', tokenA, '/v1/cash-registers?businessPremisesId=nope');
    expect([bad.status, bad.body.error]).toEqual([400, 'invalid_business_premises_id']);
  });
});

describe('premises and registers: tenant isolation', () => {
  it('shows another tenant nothing and lets it change nothing', async () => {
    const premises = await created(tokenA, '/v1/business-premises', premisesBody());
    const register = await created(tokenA, '/v1/cash-registers', registerBody(premises.id));
    const premisesUrl = `/v1/business-premises/${String(premises.id)}`;
    const registerUrl = `/v1/cash-registers/${String(register.id)}`;

    const answers = [
      await call('GET', tokenB, premisesUrl),
      await call('GET', tokenB, registerUrl),
      await call('PATCH', tokenB, premisesUrl, { name: 'x' }),
      await call('PATCH', tokenB, registerUrl, { name: 'x' }),
      await call('POST', tokenB, `${premisesUrl}/deactivate`, {}),
      await call('POST', tokenB, `${registerUrl}/deactivate`, {}),
      // Tenant B adding a register to tenant A's premises.
      await call('POST', tokenB, '/v1/cash-registers', registerBody(premises.id, { code: '2' })),
      // Tenant B adding a premises under tenant A's legal entity.
      await call('POST', tokenB, '/v1/business-premises', premisesBody({ code: 'P9' })),
    ];
    expect(answers.map((a) => a.status)).toEqual([404, 404, 404, 404, 404, 404, 404, 404]);

    const lists = [
      await call('GET', tokenB, '/v1/business-premises?includeInactive=true'),
      await call('GET', tokenB, '/v1/cash-registers?includeInactive=true'),
    ];
    expect(lists[0]?.body.businessPremises).toEqual([]);
    expect(lists[1]?.body.cashRegisters).toEqual([]);

    expect((await call('GET', tokenA, premisesUrl)).body).toEqual(premises);
    expect((await call('GET', tokenA, registerUrl)).body).toEqual(register);
  });

  it('has no way to delete either', async () => {
    const premises = await created(tokenA, '/v1/business-premises', premisesBody());
    const register = await created(tokenA, '/v1/cash-registers', registerBody(premises.id));
    expect((await call('DELETE', tokenA, `/v1/cash-registers/${String(register.id)}`)).status).toBe(
      404,
    );
    expect(
      (await call('DELETE', tokenA, `/v1/business-premises/${String(premises.id)}`)).status,
    ).toBe(404);
  });
});
