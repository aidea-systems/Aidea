import {
  type AccountId,
  type LegalEntityId,
  isErr,
  isOk,
  parseOib,
  runWithTenantContext,
  unsafeAccountId,
} from '@bi/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Database, withExplicitTenant } from '../src/index.js';
import { findAccountById } from '../src/infrastructure/repositories/account-repository.js';
import { createAccount } from '../src/services/create-account.js';
import { createLegalEntity } from '../src/services/create-legal-entity.js';
import { deactivateAccount } from '../src/services/deactivate-account.js';
import { reactivateAccount } from '../src/services/reactivate-account.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_TENANT_B,
  FINANCIAL_USER_A,
  FINANCIAL_USER_B,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

const OIB_LE = mustOib('18683136487');

function mustOib(input: string) {
  const r = parseOib(input);
  if (!isOk(r)) throw new Error(`fixture OIB ${input}`);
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

async function setupLE(): Promise<LegalEntityId> {
  const r = await runWithTenantContext(
    { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
    () => createLegalEntity(userDb, { name: 'Parent Co', oib: OIB_LE }),
  );
  if (!isOk(r)) throw new Error(`setupLE failed: ${JSON.stringify(r.error)}`);
  return r.value.id;
}

async function setupAccount(
  legalEntityId: LegalEntityId,
  code = '1000',
  name = 'Cash',
  parentId: AccountId | null = null,
) {
  const r = await runWithTenantContext(
    { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
    () =>
      createAccount(userDb, {
        legalEntityId,
        code,
        name,
        accountType: 'asset',
        ...(parentId !== null ? { parentId } : {}),
      }),
  );
  if (!isOk(r)) throw new Error(`setupAccount failed: ${JSON.stringify(r.error)}`);
  return r.value;
}

describe('deactivateAccount: happy path', () => {
  it('deactivates an active Account and appends a lifecycle entry with reason', async () => {
    const leId = await setupLE();
    const acct = await setupAccount(leId);

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateAccount(userDb, acct.id, 'closed FY2025'),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.isActive).toBe(false);
    expect(r.value.deactivatedAt).not.toBeNull();
    const history = r.value.metadata.lifecycle_history;
    expect(Array.isArray(history)).toBe(true);
    if (Array.isArray(history)) {
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({ event: 'deactivate', reason: 'closed FY2025' });
    }
  });

  it('without reason: deactivates and appends an entry with reason=null', async () => {
    const leId = await setupLE();
    const acct = await setupAccount(leId);

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateAccount(userDb, acct.id),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.isActive).toBe(false);
    const history = r.value.metadata.lifecycle_history;
    expect(Array.isArray(history)).toBe(true);
    if (Array.isArray(history)) {
      expect(history[0]).toMatchObject({ event: 'deactivate', reason: null });
    }
  });

  it('idempotent on already-inactive: preserves deactivatedAt; reason still appends history', async () => {
    const leId = await setupLE();
    const acct = await setupAccount(leId);

    const first = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateAccount(userDb, acct.id, 'first'),
    );
    if (!isOk(first)) throw new Error('first deactivate');
    const firstAt = first.value.deactivatedAt;

    const second = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateAccount(userDb, acct.id, 'second'),
    );
    expect(isOk(second)).toBe(true);
    if (!isOk(second)) return;
    expect(second.value.deactivatedAt?.getTime()).toBe(firstAt?.getTime());
    const history = second.value.metadata.lifecycle_history;
    expect(Array.isArray(history)).toBe(true);
    if (Array.isArray(history)) {
      expect(history).toHaveLength(2);
      expect(history[1]).toMatchObject({ reason: 'second' });
    }
  });

  it('already-inactive with no reason: true no-op, updatedAt preserved', async () => {
    const leId = await setupLE();
    const acct = await setupAccount(leId);

    const first = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateAccount(userDb, acct.id),
    );
    if (!isOk(first)) throw new Error('first deactivate');
    const firstUpdatedAt = first.value.updatedAt.getTime();

    // brief wait to ensure now() would yield a later timestamp if a second
    // UPDATE actually fired.
    await new Promise((r) => setTimeout(r, 25));

    const second = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateAccount(userDb, acct.id),
    );
    if (!isOk(second)) throw new Error('second deactivate');
    expect(second.value.updatedAt.getTime()).toBe(firstUpdatedAt);
    const history = second.value.metadata.lifecycle_history;
    if (Array.isArray(history)) {
      expect(history).toHaveLength(1); // no second entry appended
    }
  });

  it('returns AccountNotFound for a non-existent id', async () => {
    await setupLE();
    const fake = unsafeAccountId('00000000-0000-0000-0000-deadbeef0020');
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateAccount(userDb, fake),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('AccountNotFound');
  });

  it('cross-tenant: AccountNotFound (RLS hides it)', async () => {
    const leId = await setupLE();
    const acct = await setupAccount(leId);

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_B, userId: FINANCIAL_USER_B, roles: [] },
      () => deactivateAccount(userDb, acct.id),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('AccountNotFound');

    // Tenant A still sees the row as active.
    const stillActive = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => findAccountById(tx, acct.id),
    );
    expect(stillActive?.isActive).toBe(true);
  });
});

describe('deactivateAccount: cascade-not-applied', () => {
  it('deactivating a parent does NOT deactivate its children — independent lifecycle', async () => {
    const leId = await setupLE();
    const parent = await setupAccount(leId, '1', 'Parent');
    const child1 = await setupAccount(leId, '1000', 'Child 1', parent.id);
    const child2 = await setupAccount(leId, '1100', 'Child 2', parent.id);

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateAccount(userDb, parent.id, 'restructuring'),
    );
    if (!isOk(r)) throw new Error('parent deactivate failed');
    expect(r.value.isActive).toBe(false);

    // Children must remain active.
    const c1 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findAccountById(tx, child1.id),
    );
    const c2 = await withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, (tx) =>
      findAccountById(tx, child2.id),
    );
    expect(c1?.isActive).toBe(true);
    expect(c2?.isActive).toBe(true);
    expect(c1?.deactivatedAt).toBeNull();
    expect(c2?.deactivatedAt).toBeNull();
  });
});

describe('reactivateAccount: happy path', () => {
  it('reactivates an inactive Account, clears deactivatedAt, appends history', async () => {
    const leId = await setupLE();
    const acct = await setupAccount(leId);

    const deact = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateAccount(userDb, acct.id, 'd1'),
    );
    if (!isOk(deact)) throw new Error('deact');
    expect(deact.value.isActive).toBe(false);

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => reactivateAccount(userDb, acct.id, 're-opened'),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.isActive).toBe(true);
    expect(r.value.deactivatedAt).toBeNull();
    const history = r.value.metadata.lifecycle_history;
    expect(Array.isArray(history)).toBe(true);
    if (Array.isArray(history)) {
      expect(history).toHaveLength(2);
      expect(history[0]).toMatchObject({ event: 'deactivate', reason: 'd1' });
      expect(history[1]).toMatchObject({ event: 'reactivate', reason: 're-opened' });
    }
  });

  it('idempotent on already-active: no-op when no reason', async () => {
    const leId = await setupLE();
    const acct = await setupAccount(leId);

    await new Promise((r) => setTimeout(r, 25));
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => reactivateAccount(userDb, acct.id),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.isActive).toBe(true);
    expect(r.value.updatedAt.getTime()).toBe(acct.updatedAt.getTime());
  });

  it('already-active with reason: appends history without changing state', async () => {
    const leId = await setupLE();
    const acct = await setupAccount(leId);

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => reactivateAccount(userDb, acct.id, 'just because'),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.isActive).toBe(true);
    const history = r.value.metadata.lifecycle_history;
    expect(Array.isArray(history)).toBe(true);
    if (Array.isArray(history)) {
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({ event: 'reactivate', reason: 'just because' });
    }
  });

  it('returns AccountNotFound for non-existent id', async () => {
    await setupLE();
    const fake = unsafeAccountId('00000000-0000-0000-0000-deadbeef0030');
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => reactivateAccount(userDb, fake),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('AccountNotFound');
  });
});
