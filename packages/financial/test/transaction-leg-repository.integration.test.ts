import {
  type AccountId,
  type LegalEntityId,
  type PartyId,
  isOk,
  parseOib,
  unsafePartyId,
} from '@bi/core';
import { type Database, withExplicitTenant } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type AccountInsertData,
  insertAccount,
  listTransactionLegsByAccount,
  listTransactionLegsByParty,
  listTransactionLegsByTags,
} from '../src/index.js';
import { bootstrapTestLegalEntity } from './helpers/bootstrap-legal-entity.js';
import { bootstrapTestTransaction } from './helpers/bootstrap-transaction.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_USER_A,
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

async function setupLE() {
  return withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
    bootstrapTestLegalEntity(tx, {
      tenantId: FINANCIAL_TENANT_A,
      name: 'Leg Test LE',
      oib: OIB_A,
      vatId: null,
      fiscalYearStart: { month: 1, day: 1 },
      defaultCurrency: 'EUR',
    }),
  );
}

async function setupAccounts(
  legalEntityId: LegalEntityId,
): Promise<{ cash: AccountId; revenue: AccountId; expense: AccountId }> {
  const cash = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
    insertAccount(tx, {
      tenantId: FINANCIAL_TENANT_A,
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
  const revenue = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
    insertAccount(tx, {
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId,
      code: '4100',
      name: 'Sales',
      parentId: null,
      accountType: 'revenue',
      normalBalance: 'credit',
      isPostable: true,
      currency: null,
      description: null,
    } satisfies AccountInsertData),
  );
  const expense = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
    insertAccount(tx, {
      tenantId: FINANCIAL_TENANT_A,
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

async function getSelfPartyId(legalEntityId: LegalEntityId): Promise<PartyId> {
  // The bootstrap helper creates a self-Party for every LegalEntity. Look it
  // up via raw SQL through the superuser connection (bypasses RLS) so this
  // test helper doesn't depend on tenant context.
  const rows = await superuserDb.execute(
    sql`select id from app.parties where legal_entity_id = ${legalEntityId} and type = 'self' limit 1`,
  );
  const row = (rows as unknown as Array<{ id: string }>)[0];
  if (!row) throw new Error('getSelfPartyId: self-party not found');
  return unsafePartyId(row.id);
}

describe('transaction-leg-repository: listTransactionLegsByAccount', () => {
  it('returns legs scoped to (legal_entity, account)', async () => {
    const le = await setupLE();
    const { cash, revenue } = await setupAccounts(le.id);

    // Two transactions, both touching cash + revenue.
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestTransaction(tx, {
        tenantId: FINANCIAL_TENANT_A,
        legalEntityId: le.id,
        transactionNumber: 1,
        effectiveDate: '2026-04-15',
        currency: 'EUR',
        sourceKind: 'system',
        createdBy: FINANCIAL_USER_A,
        legs: [
          { lineNumber: 1, accountId: cash, direction: 'debit', amount: 10000n },
          { lineNumber: 2, accountId: revenue, direction: 'credit', amount: 10000n },
        ],
      }),
    );
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestTransaction(tx, {
        tenantId: FINANCIAL_TENANT_A,
        legalEntityId: le.id,
        transactionNumber: 2,
        effectiveDate: '2026-04-16',
        currency: 'EUR',
        sourceKind: 'system',
        createdBy: FINANCIAL_USER_A,
        legs: [
          { lineNumber: 1, accountId: cash, direction: 'debit', amount: 5000n },
          { lineNumber: 2, accountId: revenue, direction: 'credit', amount: 5000n },
        ],
      }),
    );

    const cashLegs = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listTransactionLegsByAccount(tx, le.id, cash, null, 50),
    );
    expect(cashLegs.legs).toHaveLength(2);
    expect(cashLegs.legs.every((l) => l.accountId === cash)).toBe(true);
    expect(cashLegs.legs.every((l) => l.direction === 'debit')).toBe(true);

    const revenueLegs = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => listTransactionLegsByAccount(tx, le.id, revenue, null, 50),
    );
    expect(revenueLegs.legs).toHaveLength(2);
    expect(revenueLegs.legs.every((l) => l.direction === 'credit')).toBe(true);
  });
});

describe('transaction-leg-repository: listTransactionLegsByParty', () => {
  it('returns only legs whose party_id matches', async () => {
    const le = await setupLE();
    const { cash, revenue } = await setupAccounts(le.id);
    const selfParty = await getSelfPartyId(le.id);

    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestTransaction(tx, {
        tenantId: FINANCIAL_TENANT_A,
        legalEntityId: le.id,
        transactionNumber: 1,
        effectiveDate: '2026-04-15',
        currency: 'EUR',
        sourceKind: 'system',
        createdBy: FINANCIAL_USER_A,
        legs: [
          { lineNumber: 1, accountId: cash, direction: 'debit', amount: 7000n, partyId: selfParty },
          { lineNumber: 2, accountId: revenue, direction: 'credit', amount: 7000n },
        ],
      }),
    );

    const partyLegs = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listTransactionLegsByParty(tx, le.id, selfParty, null, 50),
    );
    expect(partyLegs.legs).toHaveLength(1);
    expect(partyLegs.legs[0]?.partyId).toBe(selfParty);
    expect(partyLegs.legs[0]?.amount).toBe(7000n);
  });
});

describe('transaction-leg-repository: listTransactionLegsByTags', () => {
  it('returns legs whose tags contain the predicate', async () => {
    const le = await setupLE();
    const { cash, revenue, expense } = await setupAccounts(le.id);

    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestTransaction(tx, {
        tenantId: FINANCIAL_TENANT_A,
        legalEntityId: le.id,
        transactionNumber: 1,
        effectiveDate: '2026-04-15',
        currency: 'EUR',
        sourceKind: 'system',
        createdBy: FINANCIAL_USER_A,
        legs: [
          {
            lineNumber: 1,
            accountId: cash,
            direction: 'debit',
            amount: 1000n,
            tags: { 'coffee_shop.shop_id': 'shop-A' },
          },
          {
            lineNumber: 2,
            accountId: revenue,
            direction: 'credit',
            amount: 1000n,
            tags: { 'coffee_shop.shop_id': 'shop-A' },
          },
        ],
      }),
    );
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      bootstrapTestTransaction(tx, {
        tenantId: FINANCIAL_TENANT_A,
        legalEntityId: le.id,
        transactionNumber: 2,
        effectiveDate: '2026-04-16',
        currency: 'EUR',
        sourceKind: 'system',
        createdBy: FINANCIAL_USER_A,
        legs: [
          {
            lineNumber: 1,
            accountId: expense,
            direction: 'debit',
            amount: 2000n,
            tags: { 'coffee_shop.shop_id': 'shop-B' },
          },
          {
            lineNumber: 2,
            accountId: cash,
            direction: 'credit',
            amount: 2000n,
            tags: { 'coffee_shop.shop_id': 'shop-B' },
          },
        ],
      }),
    );

    const shopA = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listTransactionLegsByTags(tx, { 'coffee_shop.shop_id': 'shop-A' }, null, 50),
    );
    expect(shopA.legs).toHaveLength(2);
    expect(shopA.legs.every((l) => l.tags['coffee_shop.shop_id'] === 'shop-A')).toBe(true);

    const shopB = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      listTransactionLegsByTags(tx, { 'coffee_shop.shop_id': 'shop-B' }, null, 50),
    );
    expect(shopB.legs).toHaveLength(2);
  });
});

// =============================================================================
// Balance trigger — deferred semantics
//
// Per Session 2.1 adjustment #1: an explicit pair of tests pinning both
// directions of the deferred constraint trigger.
//
// 1. Three legs (debit 100 + credit 50 + credit 50) inside a single
//    transaction: each insert succeeds (no immediate exception); COMMIT
//    succeeds.
// 2. Two legs (debit 100 + credit 50) inside a single transaction:
//    each insert succeeds (no immediate exception); COMMIT fails with
//    constraint name `transaction_legs_balance_check`.
// =============================================================================

describe('transaction-leg-repository: balance trigger deferred semantics', () => {
  it('three-leg balanced transaction: inserts succeed and COMMIT succeeds', async () => {
    const le = await setupLE();
    const { cash, revenue, expense } = await setupAccounts(le.id);

    // The bootstrap helper opens a single Transaction (BEGIN..COMMIT) that
    // inserts the parent Transaction row and then all legs. Each leg
    // insert is one statement; if the trigger were immediate, the first
    // leg would fail (debit=100, credit=0). The fact that the three
    // inserts complete without error and the COMMIT succeeds proves the
    // trigger is deferred-to-commit.
    await expect(
      withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        bootstrapTestTransaction(tx, {
          tenantId: FINANCIAL_TENANT_A,
          legalEntityId: le.id,
          transactionNumber: 1,
          effectiveDate: '2026-04-15',
          currency: 'EUR',
          sourceKind: 'system',
          createdBy: FINANCIAL_USER_A,
          legs: [
            { lineNumber: 1, accountId: cash, direction: 'debit', amount: 100n },
            { lineNumber: 2, accountId: revenue, direction: 'credit', amount: 50n },
            { lineNumber: 3, accountId: expense, direction: 'credit', amount: 50n },
          ],
        }),
      ),
    ).resolves.toBeDefined();
  });

  it('two-leg unbalanced transaction: inserts succeed, COMMIT fails with constraint name', async () => {
    const le = await setupLE();
    const { cash, revenue } = await setupAccounts(le.id);

    let caught: unknown = null;
    try {
      await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
        bootstrapTestTransaction(tx, {
          tenantId: FINANCIAL_TENANT_A,
          legalEntityId: le.id,
          transactionNumber: 1,
          effectiveDate: '2026-04-15',
          currency: 'EUR',
          sourceKind: 'system',
          createdBy: FINANCIAL_USER_A,
          legs: [
            { lineNumber: 1, accountId: cash, direction: 'debit', amount: 100n },
            { lineNumber: 2, accountId: revenue, direction: 'credit', amount: 50n },
          ],
        }),
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).not.toBeNull();
    // postgres-js surfaces SQLSTATE on the error as `code` and the
    // constraint name as `constraint_name`.
    const err = caught as { code?: string; constraint_name?: string; message?: string };
    expect(err.constraint_name).toBe('transaction_legs_balance_check');
    expect(err.message ?? '').toMatch(/unbalanced/);
  });
});
