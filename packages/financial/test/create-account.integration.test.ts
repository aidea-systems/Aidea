import {
  type LegalEntityId,
  isErr,
  isOk,
  parseOib,
  runWithTenantContext,
  unsafeAccountId,
  unsafeLegalEntityId,
} from '@bi/core';
import { type Database, withExplicitTenant } from '@bi/db';
import { afterAll, beforeAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import type { AccountType } from '../src/index.js';
import { findAccountById } from '../src/infrastructure/repositories/account-repository.js';
import { createAccount } from '../src/services/create-account.js';
import { createLegalEntity } from '../src/services/create-legal-entity.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_TENANT_B,
  FINANCIAL_USER_A,
  FINANCIAL_USER_B,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

const OIB_LE_A = mustOib('18683136487');
const OIB_LE_B = mustOib('11111111119');

function mustOib(input: string) {
  const r = parseOib(input);
  if (!isOk(r)) throw new Error(`Test fixture OIB ${input} is invalid`);
  return r.value;
}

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

async function setupLE(
  tenantId: string,
  userId: string,
  oib = OIB_LE_A,
  name = 'Parent Co',
): Promise<LegalEntityId> {
  const r = await runWithTenantContext({ tenantId, userId, roles: [] }, () =>
    createLegalEntity(userDb, { name, oib }),
  );
  if (!isOk(r)) throw new Error(`setupLE failed: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

describe('createAccount: happy path', () => {
  it('creates an account with no parent and minimal input', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createAccount(userDb, {
          legalEntityId: leId,
          code: '1',
          name: 'Assets',
          accountType: 'asset',
          isPostable: false,
        }),
    );
    expect(isOk(result)).toBe(true);
    if (!isOk(result)) return;
    const created = result.value;
    expect(created.code).toBe('1');
    expect(created.name).toBe('Assets');
    expect(created.legalEntityId).toBe(leId);
    expect(created.tenantId).toBe(FINANCIAL_TENANT_A);
    expect(created.parentId).toBeNull();
    expect(created.accountType).toBe('asset');
    expect(created.normalBalance).toBe('debit'); // derived
    expect(created.isPostable).toBe(false);
    expect(created.currency).toBeNull();
    expect(created.description).toBeNull();
    expect(created.isActive).toBe(true);
    expect(created.deactivatedAt).toBeNull();

    const fetched = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findAccountById(tx, created.id),
    );
    expect(fetched?.id).toBe(created.id);
  });

  it('creates an account with a parent in the same LegalEntity', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const parentR = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createAccount(userDb, {
          legalEntityId: leId,
          code: '1',
          name: 'Assets',
          accountType: 'asset',
          isPostable: false,
        }),
    );
    if (!isOk(parentR)) throw new Error('parent create failed');
    const parent = parentR.value;

    const childR = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createAccount(userDb, {
          legalEntityId: leId,
          code: '1000',
          name: 'Cash',
          accountType: 'asset',
          parentId: parent.id,
          currency: 'EUR',
          description: 'Cash on hand',
        }),
    );
    expect(isOk(childR)).toBe(true);
    if (!isOk(childR)) return;
    expect(childR.value.parentId).toBe(parent.id);
    expect(childR.value.currency).toBe('EUR');
    expect(childR.value.description).toBe('Cash on hand');
  });

  it('accepts an inactive parent (deactivation does not break hierarchy)', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const parentR = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createAccount(userDb, {
          legalEntityId: leId,
          code: '1',
          name: 'Old Parent',
          accountType: 'asset',
          isPostable: false,
        }),
    );
    if (!isOk(parentR)) throw new Error('parent create failed');
    const parent = parentR.value;

    // Deactivate the parent directly (no service for it in 1.3a).
    await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, async (tx) => {
      const { accounts } = await import('../src/infrastructure/db/tables/accounts.js');
      const { eq, sql } = await import('drizzle-orm');
      await tx
        .update(accounts)
        .set({ isActive: false, deactivatedAt: sql`now()` })
        .where(eq(accounts.id, parent.id));
    });

    const childR = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createAccount(userDb, {
          legalEntityId: leId,
          code: '1000',
          name: 'Child',
          accountType: 'asset',
          parentId: parent.id,
        }),
    );
    expect(isOk(childR)).toBe(true);
  });
});

describe('createAccount: normalBalance derivation matches the cross-field CHECK partition', () => {
  it.each([
    ['asset', 'debit'],
    ['liability', 'credit'],
    ['equity', 'credit'],
    ['revenue', 'credit'],
    ['expense', 'debit'],
  ] as const)('%s → %s', async (accountType, expectedNormalBalance) => {
    const leId = await setupLE(
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      OIB_LE_A,
      `${accountType} test`,
    );
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createAccount(userDb, {
          legalEntityId: leId,
          code: `code-${accountType}`,
          name: `Test ${accountType}`,
          accountType,
        }),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.accountType).toBe(accountType);
    expect(r.value.normalBalance).toBe(expectedNormalBalance);
  });
});

describe('createAccount: error variants', () => {
  it('LegalEntityNotFound when the legal_entity_id does not exist', async () => {
    const fakeLeId = unsafeLegalEntityId('00000000-0000-0000-0000-000000000099');
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createAccount(userDb, {
          legalEntityId: fakeLeId,
          code: '1',
          name: 'X',
          accountType: 'asset',
        }),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('LegalEntityNotFound');
  });

  it('ParentAccountNotFound when the parentId does not exist', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const fakeParentId = unsafeAccountId('00000000-0000-0000-0000-000000000088');
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createAccount(userDb, {
          legalEntityId: leId,
          code: '1',
          name: 'X',
          accountType: 'asset',
          parentId: fakeParentId,
        }),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('ParentAccountNotFound');
  });

  it('ParentAccountInDifferentLegalEntity when the parent is in another LE', async () => {
    const leA = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A, OIB_LE_A, 'LE A');
    const leB = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A, OIB_LE_B, 'LE B');

    const parentInB = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createAccount(userDb, {
          legalEntityId: leB,
          code: '1',
          name: 'B-side',
          accountType: 'asset',
        }),
    );
    if (!isOk(parentInB)) throw new Error('parent create failed');

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createAccount(userDb, {
          legalEntityId: leA,
          code: '1000',
          name: 'Cross-LE child attempt',
          accountType: 'asset',
          parentId: parentInB.value.id,
        }),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('ParentAccountInDifferentLegalEntity');
    if (r.error.kind === 'ParentAccountInDifferentLegalEntity') {
      expect(r.error.expected).toBe(leA);
      expect(r.error.actual).toBe(leB);
    }
  });

  it('AccountCodeAlreadyExists when (legal_entity_id, code) collides', async () => {
    const leId = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A);
    const first = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createAccount(userDb, {
          legalEntityId: leId,
          code: '4100',
          name: 'Sales',
          accountType: 'revenue',
        }),
    );
    expect(isOk(first)).toBe(true);

    const dup = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createAccount(userDb, {
          legalEntityId: leId,
          code: '4100',
          name: 'Sales V2',
          accountType: 'revenue',
        }),
    );
    expect(isErr(dup)).toBe(true);
    if (!isErr(dup)) return;
    expect(dup.error.kind).toBe('AccountCodeAlreadyExists');
  });

  it('same code in different LegalEntities succeeds (uniqueness is per-LE)', async () => {
    const leA = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A, OIB_LE_A, 'LE A');
    const leB = await setupLE(FINANCIAL_TENANT_A, FINANCIAL_USER_A, OIB_LE_B, 'LE B');

    const first = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createAccount(userDb, {
          legalEntityId: leA,
          code: '4100',
          name: 'Sales',
          accountType: 'revenue',
        }),
    );
    expect(isOk(first)).toBe(true);

    const second = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createAccount(userDb, {
          legalEntityId: leB,
          code: '4100',
          name: 'Sales (LE B)',
          accountType: 'revenue',
        }),
    );
    expect(isOk(second)).toBe(true);
  });
});

describe('createAccount: type-layer guarantees', () => {
  it('CreateAccountInput rejects normalBalance — derived, not user-supplied', () => {
    type Input = Parameters<typeof createAccount>[1];
    expectTypeOf<Input>().not.toHaveProperty('normalBalance');
  });

  it('accountType is the closed AccountType union', () => {
    type Input = Parameters<typeof createAccount>[1];
    expectTypeOf<Input['accountType']>().toEqualTypeOf<AccountType>();
  });
});
