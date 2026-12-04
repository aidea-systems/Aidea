import {
  type AccountId,
  type LegalEntityId,
  type TransactionId,
  isOk,
  parseOib,
  unsafeTransactionId,
} from '@bi/core';
import { type Database, withExplicitTenant } from '@bi/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type AccountInsertData,
  findTransactionById,
  findTransactionByNumber,
  findTransactionLegsByTransactionId,
  insertAccount,
  listTransactions,
} from '../src/index.js';
import { bootstrapTestLegalEntity } from './helpers/bootstrap-legal-entity.js';
import { bootstrapTestTransaction } from './helpers/bootstrap-transaction.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_TENANT_B,
  FINANCIAL_USER_A,
  FINANCIAL_USER_B,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

const OIB_A = (() => {
  const r = parseOib('18683136487');
  if (!isOk(r)) throw new Error('Test fixture OIB invalid');
  return r.value;
})();

const OIB_B = (() => {
  const r = parseOib('69435151530');
  if (!isOk(r)) throw new Error('Test fixture OIB invalid');
  return r.value;
})();

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
  await cleanupFinancialTestData(superuserDb);
});

afterAll(async () => {
  await cleanupFinancialTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupFinancialTestData(superuserDb);
});

async function setupLE(tenantId = FINANCIAL_TENANT_A, userId = FINANCIAL_USER_A) {
  const oib = tenantId === FINANCIAL_TENANT_A ? OIB_A : OIB_B;
  return withExplicitTenant(userDb, tenantId, userId, (tx) =>
    bootstrapTestLegalEntity(tx, {
      tenantId,
      name: `LE for tenant ${tenantId.slice(-4)}`,
      oib,
      vatId: null,
      fiscalYearStart: { month: 1, day: 1 },
      defaultCurrency: 'EUR',
    }),
  );
}

async function setupAccounts(
  tenantId: string,
  userId: string,
  legalEntityId: LegalEntityId,
): Promise<{ cash: AccountId; revenue: AccountId; expense: AccountId }> {
  const cash = await withExplicitTenant(userDb, tenantId, userId, (tx) =>
    insertAccount(tx, {
      tenantId,
      legalEntityId,
      code: '1020',
      name: 'Cash',
      parentId: null,
      accountType: 'asset',
      normalBalance: 'debit',
      isPostable: true,
      currency: 'EUR',
      description: null,
    } satisfies AccountInsertData),
  );
  const revenue = await withExplicitTenant(userDb, tenantId, userId, (tx) =>
    insertAccount(tx, {
      tenantId,
      legalEntityId,
      code: '4100',
      name: 'Sales revenue',
      parentId: null,
      accountType: 'revenue',
      normalBalance: 'credit',
      isPostable: true,
      currency: null,
      description: null,
    } satisfies AccountInsertData),
  );
  const expense = await withExplicitTenant(userDb, tenantId, userId, (tx) =>
    insertAccount(tx, {
      tenantId,
      legalEntityId,
      code: '4400',
      name: 'Office supplies',
      parentId: null,
      accountType: 'expense',
      normalBalance: 'debit',
      isPostable: true,
      currency: null,
      description: null,
    } satisfies AccountInsertData),
  );
  return { cash: cash.id, revenue: revenue.id, expense: expense.id };
}

async function postSimpleSale(
  tenantId: string,
  userId: string,
  legalEntityId: LegalEntityId,
  cashAccountId: AccountId,
  revenueAccountId: AccountId,
  opts: { number: number; effectiveDate: string; amount?: bigint } = {
    number: 1,
    effectiveDate: '2026-04-15',
  },
): Promise<TransactionId> {
  const amount = opts.amount ?? 10000n;
  return withExplicitTenant(userDb, tenantId, userId, (tx) =>
    bootstrapTestTransaction(tx, {
      tenantId,
      legalEntityId,
      transactionNumber: opts.number,
      effectiveDate: opts.effectiveDate,
      currency: 'EUR',
      sourceKind: 'system',
      createdBy: userId,
      legs: [
        {
          lineNumber: 1,
          accountId: cashAccountId,
          direction: 'debit',
          amount,
        },
        {
          lineNumber: 2,
          accountId: revenueAccountId,
          direction: 'credit',
          amount,
        },
      ],
    }),
  );
}

describe('transaction-repository: insert + findTransactionById round-trip', () => {
  it('round-trips a balanced Transaction with two legs', async () => {
    const le = await setupLE();
    const { cash, revenue } = await setupAccounts(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id);

    const txId = await postSimpleSale(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id, cash, revenue);

    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findTransactionById(tx, txId),
    );
    expect(found).not.toBeNull();
    expect(found?.id).toBe(txId);
    expect(found?.legalEntityId).toBe(le.id);
    expect(found?.transactionNumber).toBe(1);
    expect(found?.yearOfEffectiveDate).toBe(2026);
    expect(found?.currency).toBe('EUR');
    expect(found?.status).toBe('posted');
    expect(found?.sourceKind).toBe('system');
    expect(found?.metadata).toEqual({});
  });

  it('returns null for a non-existent id', async () => {
    const fake = unsafeTransactionId('00000000-0000-0000-0000-000000099999');
    const r = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findTransactionById(tx, fake),
    );
    expect(r).toBeNull();
  });
});

describe('transaction-repository: findTransactionByNumber', () => {
  it('finds by (legalEntityId, year, number)', async () => {
    const le = await setupLE();
    const { cash, revenue } = await setupAccounts(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id);
    const txId = await postSimpleSale(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id, cash, revenue, {
      number: 42,
      effectiveDate: '2026-06-30',
    });
    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findTransactionByNumber(tx, le.id, 2026, 42),
    );
    expect(found?.id).toBe(txId);
  });

  it('returns null on year mismatch', async () => {
    const le = await setupLE();
    const { cash, revenue } = await setupAccounts(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id);
    await postSimpleSale(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id, cash, revenue, {
      number: 1,
      effectiveDate: '2026-01-01',
    });
    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findTransactionByNumber(tx, le.id, 2025, 1),
    );
    expect(found).toBeNull();
  });
});

describe('transaction-repository: findTransactionLegsByTransactionId', () => {
  it('returns legs ordered by line_number ascending', async () => {
    const le = await setupLE();
    const { cash, revenue } = await setupAccounts(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id);
    const txId = await postSimpleSale(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id, cash, revenue);

    const legs = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findTransactionLegsByTransactionId(tx, txId),
    );
    expect(legs).toHaveLength(2);
    expect(legs[0]?.lineNumber).toBe(1);
    expect(legs[0]?.direction).toBe('debit');
    expect(legs[0]?.amount).toBe(10000n);
    expect(legs[1]?.lineNumber).toBe(2);
    expect(legs[1]?.direction).toBe('credit');
  });

  it('returns empty array for a Transaction not visible to the active tenant', async () => {
    const fakeId = unsafeTransactionId('00000000-0000-0000-0000-000000099999');
    const legs = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findTransactionLegsByTransactionId(tx, fakeId),
    );
    expect(legs).toEqual([]);
  });
});

describe('transaction-repository: listTransactions cursor pagination', () => {
  it('paginates across (effective_date, id) with limit=1', async () => {
    const le = await setupLE();
    const { cash, revenue } = await setupAccounts(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id);
    await postSimpleSale(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id, cash, revenue, {
      number: 1,
      effectiveDate: '2026-04-01',
    });
    await postSimpleSale(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id, cash, revenue, {
      number: 2,
      effectiveDate: '2026-04-15',
    });
    await postSimpleSale(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id, cash, revenue, {
      number: 3,
      effectiveDate: '2026-05-01',
    });

    const page1 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listTransactions(tx, { legalEntityId: le.id }, null, 1),
    );
    expect(page1.transactions).toHaveLength(1);
    expect(page1.transactions[0]?.transactionNumber).toBe(1);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listTransactions(tx, { legalEntityId: le.id }, page1.nextCursor, 1),
    );
    expect(page2.transactions[0]?.transactionNumber).toBe(2);

    const page3 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listTransactions(tx, { legalEntityId: le.id }, page2.nextCursor, 1),
    );
    expect(page3.transactions[0]?.transactionNumber).toBe(3);
    expect(page3.nextCursor).toBeNull();
  });
});

describe('transaction-repository: listTransactions filters', () => {
  it('filters by effectiveDateAfter / effectiveDateBefore / sourceKind / status', async () => {
    const le = await setupLE();
    const { cash, revenue } = await setupAccounts(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id);
    await postSimpleSale(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id, cash, revenue, {
      number: 1,
      effectiveDate: '2026-03-01',
    });
    await postSimpleSale(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id, cash, revenue, {
      number: 2,
      effectiveDate: '2026-04-15',
    });
    await postSimpleSale(FINANCIAL_TENANT_A, FINANCIAL_USER_A, le.id, cash, revenue, {
      number: 3,
      effectiveDate: '2026-05-30',
    });

    const aprilOnly = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listTransactions(
        tx,
        {
          legalEntityId: le.id,
          effectiveDateAfter: new Date('2026-04-01'),
          effectiveDateBefore: new Date('2026-04-30'),
        },
        null,
        50,
      ),
    );
    expect(aprilOnly.transactions.map((t) => t.transactionNumber)).toEqual([2]);

    const allSystemKind = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listTransactions(tx, { legalEntityId: le.id, sourceKind: 'system' }, null, 50),
    );
    expect(allSystemKind.transactions).toHaveLength(3);

    const noInvoiceIssued = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) =>
        listTransactions(tx, { legalEntityId: le.id, sourceKind: 'invoice_issued' }, null, 50),
    );
    expect(noInvoiceIssued.transactions).toHaveLength(0);

    const allPosted = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listTransactions(tx, { legalEntityId: le.id, status: ['posted'] }, null, 50),
    );
    expect(allPosted.transactions).toHaveLength(3);

    const reversedOnly = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listTransactions(tx, { legalEntityId: le.id, status: ['reversed'] }, null, 50),
    );
    expect(reversedOnly.transactions).toHaveLength(0);
  });

  it('limit boundary throws for limit < 1 and limit > MAX_LIST_LIMIT', async () => {
    await expect(
      withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        listTransactions(tx, {}, null, 0),
      ),
    ).rejects.toThrow(/limit must be in/);
    await expect(
      withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        listTransactions(tx, {}, null, 201),
      ),
    ).rejects.toThrow(/limit must be in/);
  });
});

describe('transaction-repository: tenant isolation under RLS', () => {
  it('tenant B cannot see tenant A Transactions or legs', async () => {
    const leA = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const accountsA = await setupAccounts(FINANCIAL_TENANT_A, FINANCIAL_USER_A, leA.id);
    const txA = await postSimpleSale(
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      leA.id,
      accountsA.cash,
      accountsA.revenue,
    );

    // Tenant B independent fixture so the test verifies *isolation*, not "no data".
    const leB = await setupLE(FINANCIAL_TENANT_B, FINANCIAL_USER_B);
    const accountsB = await setupAccounts(FINANCIAL_TENANT_B, FINANCIAL_USER_B, leB.id);
    await postSimpleSale(
      FINANCIAL_TENANT_B,
      FINANCIAL_USER_B,
      leB.id,
      accountsB.cash,
      accountsB.revenue,
      { number: 1, effectiveDate: '2026-04-15' },
    );

    // Tenant B can't see tenant A's transaction.
    const fromB = await withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, (tx) =>
      findTransactionById(tx, txA),
    );
    expect(fromB).toBeNull();

    // Tenant B can't see tenant A's legs either.
    const legsFromB = await withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, (tx) =>
      findTransactionLegsByTransactionId(tx, txA),
    );
    expect(legsFromB).toEqual([]);

    // listTransactions in tenant B sees only tenant B's transactions.
    const listB = await withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, (tx) =>
      listTransactions(tx, {}, null, 50),
    );
    expect(listB.transactions).toHaveLength(1);
    expect(listB.transactions[0]?.legalEntityId).toBe(leB.id);
  });
});
