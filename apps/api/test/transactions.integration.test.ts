import { type Database, tenants, userTenantAccess } from '@bi/db';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureOwnerAtGroup } from './helpers/access.js';
import { signTestJwt } from './helpers/sign-jwt.js';
import { buildTestApp } from './helpers/test-app.js';

const TENANT_A = '00000000-0000-0000-0000-00000000aa01';
const TENANT_B = '00000000-0000-0000-0000-00000000aa02';
const USER_A = '00000000-0000-0000-0000-0000000aa0a1';
const USER_B = '00000000-0000-0000-0000-0000000aa0a2';

const OIB_RAW_A = '18683136487';
const OIB_RAW_B = '12345678903';
const MISSING_UUID = '00000000-0000-0000-0000-0000000000aa';

let app: FastifyInstance;
let serviceDb: Database;
let superuserDb: Database;
let tokenA: string;
let tokenB: string;

/** The fixture every test starts from, created through the API itself. */
let ledger: {
  legalEntityId: string;
  cash: string;
  revenue: string;
  vat: string;
  rollup: string;
};

async function cleanupTestData(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    for (const table of [
      'transaction_legs',
      'transactions',
      'cash_registers',
      'business_premises',
      'periods',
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

async function createLedger(token: string, oib: string) {
  const le = await created(token, '/v1/legal-entities', { name: 'Ledger API Co', oib });
  const legalEntityId = String(le.id);
  const account = async (code: string, accountType: string, isPostable = true) => {
    const body = await created(token, '/v1/accounts', {
      legalEntityId,
      code,
      name: `Account ${code}`,
      accountType,
      isPostable,
    });
    return String(body.id);
  };
  return {
    legalEntityId,
    cash: await account('1000', 'asset'),
    revenue: await account('7500', 'revenue'),
    vat: await account('2400', 'liability'),
    rollup: await account('1', 'asset', false),
  };
}

/** A cash sale of 12.50 EUR: 10.00 revenue and 2.50 VAT. */
function saleBody(overrides: Json = {}): Json {
  return {
    legalEntityId: ledger.legalEntityId,
    effectiveDate: '2026-03-15',
    currency: 'EUR',
    sourceKind: 'adjustment',
    description: 'Cash sale',
    legs: [
      { accountId: ledger.cash, direction: 'debit', amount: 1250, tags: { 'org.unit_id': 'u1' } },
      { accountId: ledger.revenue, direction: 'credit', amount: 1000 },
      { accountId: ledger.vat, direction: 'credit', amount: 250 },
    ],
    ...overrides,
  };
}

function twoLegs(debit: Json): Json {
  return saleBody({
    legs: [
      { accountId: ledger.cash, direction: 'debit', amount: 500, ...debit },
      { accountId: ledger.revenue, direction: 'credit', amount: 500 },
    ],
  });
}

async function closedMonth(startDate: string, endDate: string): Promise<string> {
  const period = await created(tokenA, '/v1/periods', {
    legalEntityId: ledger.legalEntityId,
    periodKind: 'month',
    startDate,
    endDate,
  });
  const closed = await call('POST', tokenA, `/v1/periods/${String(period.id)}/close`, {});
  expect(closed.status).toBe(200);
  return String(period.id);
}

beforeAll(async () => {
  ({ app, serviceDb, superuserDb } = await buildTestApp());

  await serviceDb
    .insert(tenants)
    .values([
      { id: TENANT_A, name: 'Transactions Test Tenant A' },
      { id: TENANT_B, name: 'Transactions Test Tenant B' },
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
  ledger = await createLedger(tokenA, OIB_RAW_A);
});

describe('POST /v1/transactions', () => {
  it('posts a manual entry and answers with the Transaction and its legs', async () => {
    const res = await call('POST', tokenA, '/v1/transactions', saleBody({ metadata: { a: 1 } }));

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      tenantId: TENANT_A,
      legalEntityId: ledger.legalEntityId,
      transactionNumber: 1,
      yearOfEffectiveDate: 2026,
      displayNumber: '2026-000001',
      effectiveDate: '2026-03-15',
      currency: 'EUR',
      description: 'Cash sale',
      sourceKind: 'adjustment',
      sourceId: null,
      status: 'posted',
      reversesTransactionId: null,
      reversedByTransactionId: null,
      metadata: { a: 1 },
      createdBy: USER_A,
    });
    expect(res.body.legs).toMatchObject([
      {
        lineNumber: 1,
        accountId: ledger.cash,
        direction: 'debit',
        amount: 1250,
        tags: { 'org.unit_id': 'u1' },
      },
      { lineNumber: 2, accountId: ledger.revenue, direction: 'credit', amount: 1000, tags: {} },
      { lineNumber: 3, accountId: ledger.vat, direction: 'credit', amount: 250 },
    ]);

    // The same document is served back by id.
    const fetched = await call('GET', tokenA, `/v1/transactions/${String(res.body.id)}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body).toEqual(res.body);
  });

  it('stores the cash register a leg names', async () => {
    const premises = await created(tokenA, '/v1/business-premises', {
      legalEntityId: ledger.legalEntityId,
      code: 'POSL1',
      name: 'Caffe bar Centar',
      address: { street: 'Ilica 1', postalCode: '10000', city: 'Zagreb', country: 'HR' },
    });
    const register = await created(tokenA, '/v1/cash-registers', {
      businessPremisesId: premises.id,
      code: '1',
      name: 'Šank',
      currency: 'EUR',
    });

    const res = await call(
      'POST',
      tokenA,
      '/v1/transactions',
      twoLegs({ cashRegisterId: register.id }),
    );
    expect(res.status).toBe(201);
    expect((res.body.legs as Json[]).map((l) => l.cashRegisterId)).toEqual([register.id, null]);
  });

  it('numbers consecutive entries', async () => {
    const first = await created(tokenA, '/v1/transactions', saleBody());
    const second = await created(tokenA, '/v1/transactions', saleBody());
    expect([first.displayNumber, second.displayNumber]).toEqual(['2026-000001', '2026-000002']);
  });

  it('answers 400 invalid_body for a malformed request', async () => {
    const malformed: Json[] = [
      saleBody({ status: 'posted' }), // server-decided field
      saleBody({ transactionNumber: 7 }),
      saleBody({ sourceKind: 'system' }), // not postable by hand
      saleBody({ sourceKind: 'reversal' }),
      saleBody({ effectiveDate: '2026-02-30' }),
      saleBody({ effectiveDate: '2026-03-15T10:00:00Z' }),
      saleBody({ currency: 'XXX' }),
      twoLegs({ amount: 12.5 }), // minor units are integers
      twoLegs({ amount: '500' }),
      twoLegs({ direction: 'left' }),
      { ...saleBody(), legs: undefined },
    ];
    for (const payload of malformed) {
      const res = await call('POST', tokenA, '/v1/transactions', payload);
      expect([res.status, res.body.error]).toEqual([400, 'invalid_body']);
    }
  });

  it('answers 400 for a malformed id and names the leg', async () => {
    const le = await call('POST', tokenA, '/v1/transactions', saleBody({ legalEntityId: 'nope' }));
    expect([le.status, le.body.error]).toEqual([400, 'invalid_legal_entity_id']);

    const cases: Array<[Json, string]> = [
      [{ accountId: 'nope' }, 'invalid_account_id'],
      [{ partyId: 'nope' }, 'invalid_party_id'],
      [{ bankAccountId: 'nope' }, 'invalid_bank_account_id'],
      [{ cashRegisterId: 'nope' }, 'invalid_cash_register_id'],
    ];
    for (const [debit, error] of cases) {
      const res = await call('POST', tokenA, '/v1/transactions', twoLegs(debit));
      expect([res.status, res.body.error, res.body.lineNumber]).toEqual([400, error, 1]);
    }
  });

  it('answers 400 when the legs break a posting rule', async () => {
    const unbalanced = await call(
      'POST',
      tokenA,
      '/v1/transactions',
      saleBody({
        legs: [
          { accountId: ledger.cash, direction: 'debit', amount: 1250 },
          { accountId: ledger.revenue, direction: 'credit', amount: 1000 },
        ],
      }),
    );
    expect(unbalanced.status).toBe(400);
    expect(unbalanced.body).toEqual({
      error: 'UnbalancedTransaction',
      currency: 'EUR',
      totalDebit: 1250,
      totalCredit: 1000,
    });

    const oneLeg = await call(
      'POST',
      tokenA,
      '/v1/transactions',
      saleBody({ legs: [{ accountId: ledger.cash, direction: 'debit', amount: 1 }] }),
    );
    expect(oneLeg.status).toBe(400);
    expect(oneLeg.body).toMatchObject({ error: 'TooFewLegs', legCount: 1 });

    const zero = await call('POST', tokenA, '/v1/transactions', twoLegs({ amount: 0 }));
    expect(zero.status).toBe(400);
    expect(zero.body).toMatchObject({ error: 'NonPositiveLegAmount', lineNumber: 1 });
  });

  it('answers 404 for a legal entity, account, party, bank account or cash register it cannot find', async () => {
    const le = await call(
      'POST',
      tokenA,
      '/v1/transactions',
      saleBody({ legalEntityId: MISSING_UUID }),
    );
    expect([le.status, le.body.error]).toEqual([404, 'legal_entity_not_found']);

    const cases: Array<[Json, string]> = [
      [{ accountId: MISSING_UUID }, 'account_not_found'],
      [{ partyId: MISSING_UUID }, 'party_not_found'],
      [{ bankAccountId: MISSING_UUID }, 'bank_account_not_found'],
      [{ cashRegisterId: MISSING_UUID }, 'cash_register_not_found'],
    ];
    for (const [debit, error] of cases) {
      const res = await call('POST', tokenA, '/v1/transactions', twoLegs(debit));
      expect([res.status, res.body.error, res.body.lineNumber]).toEqual([404, error, 1]);
    }
  });

  it('answers 409 when an account cannot take the posting', async () => {
    const res = await call(
      'POST',
      tokenA,
      '/v1/transactions',
      twoLegs({ accountId: ledger.rollup }),
    );
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      error: 'AccountNotPostable',
      lineNumber: 1,
      accountId: ledger.rollup,
    });
  });

  it('answers 409 for a date in a closed period', async () => {
    const periodId = await closedMonth('2026-03-01', '2026-03-31');

    const res = await call('POST', tokenA, '/v1/transactions', saleBody());
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: 'PeriodNotOpen',
      periodId,
      status: 'closed',
      effectiveDate: '2026-03-15',
    });

    const list = await call('GET', tokenA, '/v1/transactions');
    expect(list.body.transactions).toEqual([]);
  });

  it('requires authentication', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/transactions', payload: saleBody() });
    expect(res.statusCode).toBe(401);
  });
});

describe('POST /v1/transactions/:id/reverse', () => {
  it('posts the reversal and marks the original', async () => {
    const original = await created(tokenA, '/v1/transactions', saleBody());

    const res = await call('POST', tokenA, `/v1/transactions/${String(original.id)}/reverse`, {
      reason: 'rung up twice',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      displayNumber: '2026-000002',
      effectiveDate: '2026-03-15',
      description: 'Reversal of 2026-000001',
      sourceKind: 'reversal',
      status: 'posted',
      reversesTransactionId: original.id,
      metadata: { reversal_reason: 'rung up twice' },
    });
    expect(res.body.legs).toMatchObject([
      { lineNumber: 1, accountId: ledger.cash, direction: 'credit', amount: 1250 },
      { lineNumber: 2, accountId: ledger.revenue, direction: 'debit', amount: 1000 },
      { lineNumber: 3, accountId: ledger.vat, direction: 'debit', amount: 250 },
    ]);

    const after = await call('GET', tokenA, `/v1/transactions/${String(original.id)}`);
    expect(after.body).toMatchObject({ status: 'reversed', reversedByTransactionId: res.body.id });
  });

  it('accepts no body at all, and a date', async () => {
    const first = await created(tokenA, '/v1/transactions', saleBody());
    const bare = await call('POST', tokenA, `/v1/transactions/${String(first.id)}/reverse`);
    expect(bare.status).toBe(201);
    expect(bare.body).toMatchObject({ effectiveDate: '2026-03-15', metadata: {} });

    const second = await created(tokenA, '/v1/transactions', saleBody());
    const dated = await call('POST', tokenA, `/v1/transactions/${String(second.id)}/reverse`, {
      effectiveDate: '2026-04-02',
    });
    expect(dated.status).toBe(201);
    expect(dated.body.effectiveDate).toBe('2026-04-02');
  });

  it('answers 409 for a second reversal and for reversing a reversal', async () => {
    const original = await created(tokenA, '/v1/transactions', saleBody());
    const reversal = await created(tokenA, `/v1/transactions/${String(original.id)}/reverse`, {});

    const again = await call('POST', tokenA, `/v1/transactions/${String(original.id)}/reverse`, {});
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({
      error: 'TransactionAlreadyReversed',
      reversedByTransactionId: reversal.id,
    });

    const ofReversal = await call(
      'POST',
      tokenA,
      `/v1/transactions/${String(reversal.id)}/reverse`,
      {},
    );
    expect([ofReversal.status, ofReversal.body.error]).toEqual([409, 'CannotReverseAReversal']);
  });

  it("answers 409 when the original's period has been closed, until a date is given", async () => {
    const original = await created(tokenA, '/v1/transactions', saleBody());
    await closedMonth('2026-03-01', '2026-03-31');
    const url = `/v1/transactions/${String(original.id)}/reverse`;

    const refused = await call('POST', tokenA, url, {});
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: 'PeriodNotOpen', effectiveDate: '2026-03-15' });

    const accepted = await call('POST', tokenA, url, { effectiveDate: '2026-04-02' });
    expect(accepted.status).toBe(201);
  });

  it('answers 404 for an unknown id and 400 for a malformed request', async () => {
    const unknown = await call('POST', tokenA, `/v1/transactions/${MISSING_UUID}/reverse`, {});
    expect([unknown.status, unknown.body.error]).toEqual([404, 'transaction_not_found']);

    const badId = await call('POST', tokenA, '/v1/transactions/nope/reverse', {});
    expect([badId.status, badId.body.error]).toEqual([400, 'invalid_transaction_id']);

    const original = await created(tokenA, '/v1/transactions', saleBody());
    const url = `/v1/transactions/${String(original.id)}/reverse`;
    for (const payload of [{ effectiveDate: 'tomorrow' }, { reason: '' }, { status: 'x' }]) {
      const res = await call('POST', tokenA, url, payload);
      expect([res.status, res.body.error]).toEqual([400, 'invalid_body']);
    }
  });
});

describe('GET /v1/transactions', () => {
  it('lists headers in date order and filters them', async () => {
    const march = await created(tokenA, '/v1/transactions', saleBody());
    const january = await created(
      tokenA,
      '/v1/transactions',
      saleBody({ effectiveDate: '2026-01-10', sourceKind: 'opening_balance' }),
    );
    const reversal = await created(tokenA, `/v1/transactions/${String(march.id)}/reverse`, {
      effectiveDate: '2026-05-01',
    });

    const ids = async (query: string): Promise<unknown[]> => {
      const res = await call('GET', tokenA, `/v1/transactions${query}`);
      expect(res.status).toBe(200);
      return (res.body.transactions as Json[]).map((t) => t.id);
    };

    const all = await call('GET', tokenA, '/v1/transactions');
    expect((all.body.transactions as Json[]).map((t) => t.id)).toEqual([
      january.id,
      march.id,
      reversal.id,
    ]);
    // Headers only: the list does not carry legs.
    expect((all.body.transactions as Json[])[0]).not.toHaveProperty('legs');
    expect(all.body.nextCursor).toBeNull();

    expect(await ids(`?legalEntityId=${ledger.legalEntityId}`)).toHaveLength(3);
    expect(await ids(`?legalEntityId=${MISSING_UUID}`)).toEqual([]);
    expect(await ids('?effectiveDateAfter=2026-03-15&effectiveDateBefore=2026-03-15')).toEqual([
      march.id,
    ]);
    expect(await ids('?effectiveDateBefore=2026-01-10')).toEqual([january.id]);
    expect(await ids('?sourceKind=reversal')).toEqual([reversal.id]);
    expect(await ids('?status=reversed')).toEqual([march.id]);
    expect(await ids('?status=posted,reversed')).toHaveLength(3);
  });

  it('pages with a cursor', async () => {
    const first = await created(
      tokenA,
      '/v1/transactions',
      saleBody({ effectiveDate: '2026-01-01' }),
    );
    const second = await created(
      tokenA,
      '/v1/transactions',
      saleBody({ effectiveDate: '2026-01-02' }),
    );

    const pageOne = await call('GET', tokenA, '/v1/transactions?limit=1');
    expect((pageOne.body.transactions as Json[]).map((t) => t.id)).toEqual([first.id]);
    expect(typeof pageOne.body.nextCursor).toBe('string');

    const pageTwo = await call(
      'GET',
      tokenA,
      `/v1/transactions?limit=1&cursor=${String(pageOne.body.nextCursor)}`,
    );
    expect((pageTwo.body.transactions as Json[]).map((t) => t.id)).toEqual([second.id]);
    expect(pageTwo.body.nextCursor).toBeNull();
  });

  it('answers 400 for a malformed query', async () => {
    const cases: Array<[string, string]> = [
      ['?status=draft', 'invalid_query'],
      ['?sourceKind=sale', 'invalid_query'],
      ['?effectiveDateAfter=2026-13-01', 'invalid_query'],
      ['?limit=0', 'invalid_query'],
      ['?legalEntityId=nope', 'invalid_legal_entity_id'],
      ['?cursor=not-a-cursor', 'invalid_cursor'],
    ];
    for (const [query, error] of cases) {
      const res = await call('GET', tokenA, `/v1/transactions${query}`);
      expect([query, res.status, res.body.error]).toEqual([query, 400, error]);
    }
  });
});

describe('/v1/transactions: tenant isolation and immutability', () => {
  it('shows another tenant nothing and lets it change nothing', async () => {
    const original = await created(tokenA, '/v1/transactions', saleBody());
    const url = `/v1/transactions/${String(original.id)}`;

    const read = await call('GET', tokenB, url);
    expect([read.status, read.body.error]).toEqual([404, 'transaction_not_found']);

    const list = await call('GET', tokenB, '/v1/transactions');
    expect(list.body.transactions).toEqual([]);

    const reverse = await call('POST', tokenB, `${url}/reverse`, {});
    expect([reverse.status, reverse.body.error]).toEqual([404, 'transaction_not_found']);

    // Tenant B posting into tenant A's books.
    const post = await call('POST', tokenB, '/v1/transactions', saleBody());
    expect([post.status, post.body.error]).toEqual([404, 'legal_entity_not_found']);

    // And with its own legal entity but tenant A's accounts.
    const own = await createLedger(tokenB, OIB_RAW_B);
    const mixed = await call(
      'POST',
      tokenB,
      '/v1/transactions',
      saleBody({ legalEntityId: own.legalEntityId }),
    );
    expect([mixed.status, mixed.body.error]).toEqual([404, 'account_not_found']);

    const untouched = await call('GET', tokenA, url);
    expect(untouched.body).toEqual(original);
  });

  it('has no way to edit or delete a posted Transaction', async () => {
    const original = await created(tokenA, '/v1/transactions', saleBody());
    const url = `/v1/transactions/${String(original.id)}`;

    expect((await call('PATCH', tokenA, url, { description: 'changed' })).status).toBe(404);
    expect((await call('DELETE', tokenA, url)).status).toBe(404);
  });
});
