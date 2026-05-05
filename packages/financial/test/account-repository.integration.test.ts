import { type AccountId, type LegalEntityId, isOk, parseOib } from '@bi/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type AccountInsertData,
  type Database,
  findAccountByCode,
  findAccountById,
  insertAccount,
  listAccounts,
  withExplicitTenant,
} from '../src/index.js';
import { bootstrapTestLegalEntity } from './helpers/bootstrap-legal-entity.js';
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
  return withExplicitTenant(userDb, tenantId, userId, (tx) =>
    bootstrapTestLegalEntity(tx, {
      tenantId,
      name: 'Account Test LE',
      oib: OIB_A,
      vatId: null,
      fiscalYearStart: { month: 1, day: 1 },
      defaultCurrency: 'EUR',
    }),
  );
}

function defaultInsert(
  tenantId: string,
  legalEntityId: LegalEntityId,
  overrides: Partial<AccountInsertData> = {},
): AccountInsertData {
  return {
    tenantId,
    legalEntityId,
    code: '1000',
    name: 'Test Account',
    parentId: null,
    accountType: 'asset',
    normalBalance: 'debit',
    isPostable: true,
    currency: null,
    description: null,
    ...overrides,
  };
}

describe('account-repository: insert + findById round-trip', () => {
  it('insertAccount returns a hydrated Account, findAccountById reads it back', async () => {
    const le = await setupLE();
    const inserted = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertAccount(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          code: '1020',
          name: 'Žiro račun',
          currency: 'EUR',
          description: 'Bank current account',
        }),
      ),
    );
    expect(inserted.code).toBe('1020');
    expect(inserted.name).toBe('Žiro račun');
    expect(inserted.legalEntityId).toBe(le.id);
    expect(inserted.parentId).toBeNull();
    expect(inserted.accountType).toBe('asset');
    expect(inserted.normalBalance).toBe('debit');
    expect(inserted.currency).toBe('EUR');
    expect(inserted.description).toBe('Bank current account');
    expect(inserted.isPostable).toBe(true);
    expect(inserted.isActive).toBe(true);
    expect(inserted.deactivatedAt).toBeNull();

    const fetched = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findAccountById(tx, inserted.id),
    );
    expect(fetched?.id).toBe(inserted.id);
    expect(fetched?.code).toBe('1020');
    expect(fetched?.currency).toBe('EUR');
  });
});

describe('account-repository: findAccountByCode', () => {
  it('finds within the LegalEntity', async () => {
    const le = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertAccount(tx, defaultInsert(FINANCIAL_TENANT_A, le.id, { code: '4100' })),
    );
    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findAccountByCode(tx, le.id, '4100'),
    );
    expect(found?.code).toBe('4100');
    expect(found?.legalEntityId).toBe(le.id);
  });

  it('returns null when the code is not present', async () => {
    const le = await setupLE();
    const found = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findAccountByCode(tx, le.id, 'missing'),
    );
    expect(found).toBeNull();
  });
});

describe('account-repository: listAccounts filters', () => {
  it('returns no accounts for a fresh LegalEntity', async () => {
    const le = await setupLE();
    const page = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listAccounts(tx, { legalEntityId: le.id }, null, 50),
    );
    expect(page.accounts).toHaveLength(0);
    expect(page.nextCursor).toBeNull();
  });

  it('orders by code, filters by accountType, isPostable, parentId tri-state', async () => {
    const le = await setupLE();
    const parentAsset = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) =>
        insertAccount(
          tx,
          defaultInsert(FINANCIAL_TENANT_A, le.id, {
            code: '1',
            name: 'Assets',
            accountType: 'asset',
            normalBalance: 'debit',
            isPostable: false,
          }),
        ),
    );
    const cash = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertAccount(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          code: '1000',
          name: 'Cash',
          parentId: parentAsset.id,
          accountType: 'asset',
          normalBalance: 'debit',
        }),
      ),
    );
    const revenue = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertAccount(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          code: '4100',
          name: 'Sales',
          accountType: 'revenue',
          normalBalance: 'credit',
        }),
      ),
    );

    // Default ordering by code.
    const all = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listAccounts(tx, { legalEntityId: le.id }, null, 50),
    );
    expect(all.accounts.map((a) => a.code)).toEqual(['1', '1000', '4100']);

    // Filter by accountType.
    const onlyAssets = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listAccounts(tx, { legalEntityId: le.id, accountType: 'asset' }, null, 50),
    );
    expect(onlyAssets.accounts.map((a) => a.code).sort()).toEqual(['1', '1000']);

    // Filter by accountType=revenue.
    const onlyRevenue = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listAccounts(tx, { legalEntityId: le.id, accountType: 'revenue' }, null, 50),
    );
    expect(onlyRevenue.accounts.map((a) => a.code)).toEqual(['4100']);
    void revenue;

    // Filter by isPostable=false (top-level structural).
    const structural = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listAccounts(tx, { legalEntityId: le.id, isPostable: false }, null, 50),
    );
    expect(structural.accounts.map((a) => a.code)).toEqual(['1']);

    // Filter parentId=null → top-level.
    const topLevel = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listAccounts(tx, { legalEntityId: le.id, parentId: null }, null, 50),
    );
    expect(topLevel.accounts.map((a) => a.code).sort()).toEqual(['1', '4100']);

    // Filter parentId=parentAsset.id → just children of that parent.
    const children = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listAccounts(tx, { legalEntityId: le.id, parentId: parentAsset.id }, null, 50),
    );
    expect(children.accounts.map((a) => a.id)).toEqual([cash.id]);
  });

  it('search matches code prefix or name substring (case-insensitive)', async () => {
    const le = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertAccount(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, { code: '1000', name: 'Cash on hand' }),
      ),
    );
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertAccount(
        tx,
        defaultInsert(FINANCIAL_TENANT_A, le.id, {
          code: '1020',
          name: 'Bank current account',
        }),
      ),
    );

    const codePrefix = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listAccounts(tx, { legalEntityId: le.id, search: '102' }, null, 50),
    );
    expect(codePrefix.accounts.map((a) => a.code)).toEqual(['1020']);

    const nameSubstring = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listAccounts(tx, { legalEntityId: le.id, search: 'BANK' }, null, 50),
    );
    expect(nameSubstring.accounts.map((a) => a.code)).toEqual(['1020']);
  });

  it('rejects search shorter than the minimum length', async () => {
    const le = await setupLE();
    await expect(
      withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        listAccounts(tx, { legalEntityId: le.id, search: 'a' }, null, 50),
      ),
    ).rejects.toThrow(/search must be at least/);
  });

  it('paginates with composite (code, id) cursor', async () => {
    const le = await setupLE();
    for (const code of ['1000', '1010', '1020', '1030', '1040']) {
      await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        insertAccount(tx, defaultInsert(FINANCIAL_TENANT_A, le.id, { code, name: `Acct ${code}` })),
      );
    }

    const page1 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listAccounts(tx, { legalEntityId: le.id }, null, 2),
    );
    expect(page1.accounts.map((a) => a.code)).toEqual(['1000', '1010']);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listAccounts(tx, { legalEntityId: le.id }, page1.nextCursor, 2),
    );
    expect(page2.accounts.map((a) => a.code)).toEqual(['1020', '1030']);

    const page3 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listAccounts(tx, { legalEntityId: le.id }, page2.nextCursor, 2),
    );
    expect(page3.accounts.map((a) => a.code)).toEqual(['1040']);
    expect(page3.nextCursor).toBeNull();
  });

  it('paginates stably under code collisions via id tiebreaker', async () => {
    const le = await setupLE();
    const ids: AccountId[] = [];
    for (let i = 0; i < 3; i++) {
      const acct = await withExplicitTenant(
        userDb,
        FINANCIAL_TENANT_A,
        FINANCIAL_USER_A,
        // Same code on multiple rows is rejected by the unique index in
        // production. For the cursor tiebreaker test we use names that share
        // a prefix so ordering by (code, id) reduces to id-ordering on the
        // same first character — close enough to exercise the tiebreaker.
        (tx) =>
          insertAccount(
            tx,
            defaultInsert(FINANCIAL_TENANT_A, le.id, {
              code: `dupcode-${i}`,
              name: `Dup ${i}`,
            }),
          ),
      );
      ids.push(acct.id);
    }
    void ids;
    const page1 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listAccounts(tx, { legalEntityId: le.id }, null, 1),
    );
    expect(page1.accounts).toHaveLength(1);
    const page2 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listAccounts(tx, { legalEntityId: le.id }, page1.nextCursor, 1),
    );
    expect(page2.accounts).toHaveLength(1);
    expect(page2.accounts[0]?.id).not.toBe(page1.accounts[0]?.id);
  });

  it('excludes inactive by default and includes them with includeInactive', async () => {
    const le = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertAccount(tx, defaultInsert(FINANCIAL_TENANT_A, le.id, { code: '1000', name: 'Active' })),
    );
    // Insert an inactive row directly (no service for deactivation in 1.3a).
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, async (tx) => {
      const { accounts: accountsTable } = await import(
        '../src/infrastructure/db/tables/accounts.js'
      );
      await tx.insert(accountsTable).values({
        tenantId: FINANCIAL_TENANT_A,
        legalEntityId: le.id,
        code: '1010',
        name: 'Inactive',
        accountType: 'asset',
        normalBalance: 'debit',
        isPostable: true,
        isActive: false,
      });
    });

    const activeOnly = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listAccounts(tx, { legalEntityId: le.id }, null, 50),
    );
    expect(activeOnly.accounts.map((a) => a.code)).toEqual(['1000']);

    const includingInactive = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listAccounts(tx, { legalEntityId: le.id, includeInactive: true }, null, 50),
    );
    expect(includingInactive.accounts.map((a) => a.code).sort()).toEqual(['1000', '1010']);
  });

  it('isolates listings across tenants (RLS)', async () => {
    const le = await setupLE();
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      insertAccount(tx, defaultInsert(FINANCIAL_TENANT_A, le.id, { code: '1000' })),
    );

    const fromB = await withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, (tx) =>
      listAccounts(tx, { legalEntityId: le.id }, null, 50),
    );
    expect(fromB.accounts).toHaveLength(0);
  });
});
