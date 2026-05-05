import {
  type LegalEntityId,
  isErr,
  isOk,
  parseOib,
  runWithTenantContext,
  unsafeAccountId,
} from '@bi/core';
import { afterAll, beforeAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { type Database, withExplicitTenant } from '../src/index.js';
import { findAccountById } from '../src/infrastructure/repositories/account-repository.js';
import { createAccount } from '../src/services/create-account.js';
import { createLegalEntity } from '../src/services/create-legal-entity.js';
import { deactivateAccount } from '../src/services/deactivate-account.js';
import { updateAccount } from '../src/services/update-account.js';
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

async function setupAccount(legalEntityId: LegalEntityId, code = '1000', name = 'Cash') {
  const r = await runWithTenantContext(
    { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
    () =>
      createAccount(userDb, {
        legalEntityId,
        code,
        name,
        accountType: 'asset',
      }),
  );
  if (!isOk(r)) throw new Error(`setupAccount failed: ${JSON.stringify(r.error)}`);
  return r.value;
}

describe('updateAccount: happy path', () => {
  it('updates name only', async () => {
    const leId = await setupLE();
    const acct = await setupAccount(leId);

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateAccount(userDb, acct.id, { name: 'Renamed Cash' }),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.name).toBe('Renamed Cash');
    expect(r.value.code).toBe('1000');
    expect(r.value.description).toBeNull();
  });

  it('updates name, description, and metadata together', async () => {
    const leId = await setupLE();
    const acct = await setupAccount(leId);

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        updateAccount(userDb, acct.id, {
          name: 'New Name',
          description: 'Custom description',
          metadata: { lob: 'coffee_shop' },
        }),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    expect(r.value.name).toBe('New Name');
    expect(r.value.description).toBe('Custom description');
    expect(r.value.metadata).toEqual({ lob: 'coffee_shop' });
  });

  it('replaces description with null', async () => {
    const leId = await setupLE();
    const acct = await setupAccount(leId);

    const set = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateAccount(userDb, acct.id, { description: 'temp' }),
    );
    if (!isOk(set)) throw new Error('initial set failed');
    expect(set.value.description).toBe('temp');

    const cleared = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateAccount(userDb, acct.id, { description: null }),
    );
    expect(isOk(cleared)).toBe(true);
    if (!isOk(cleared)) return;
    expect(cleared.value.description).toBeNull();
  });

  it('empty fields object is a no-op (idempotent)', async () => {
    const leId = await setupLE();
    const acct = await setupAccount(leId);

    const r1 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateAccount(userDb, acct.id, {}),
    );
    expect(isOk(r1)).toBe(true);
    if (!isOk(r1)) return;
    expect(r1.value.updatedAt.getTime()).toBe(acct.updatedAt.getTime());
  });

  it('replace-not-merge for metadata', async () => {
    const leId = await setupLE();
    const acct = await setupAccount(leId);

    const first = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateAccount(userDb, acct.id, { metadata: { foo: 1 } }),
    );
    if (!isOk(first)) throw new Error('first update');
    const second = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateAccount(userDb, acct.id, { metadata: { bar: 2 } }),
    );
    expect(isOk(second)).toBe(true);
    if (!isOk(second)) return;
    expect(second.value.metadata).toEqual({ bar: 2 });
    expect(second.value.metadata.foo).toBeUndefined();
  });
});

describe('updateAccount: error variants', () => {
  it('AccountNotFound for a random id', async () => {
    await setupLE();
    const fake = unsafeAccountId('00000000-0000-0000-0000-deadbeef0010');
    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateAccount(userDb, fake, { name: 'X' }),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('AccountNotFound');
  });

  it('CannotUpdateInactiveAccount once deactivated', async () => {
    const leId = await setupLE();
    const acct = await setupAccount(leId);

    const deact = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateAccount(userDb, acct.id, 'closing it'),
    );
    if (!isOk(deact)) throw new Error('deactivate failed');

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateAccount(userDb, acct.id, { name: 'try edit' }),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('CannotUpdateInactiveAccount');
  });

  it('cross-tenant: AccountNotFound (RLS hides it)', async () => {
    const leId = await setupLE();
    const acct = await setupAccount(leId);

    const r = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_B, userId: FINANCIAL_USER_B, roles: [] },
      () => updateAccount(userDb, acct.id, { name: 'sneak' }),
    );
    expect(isErr(r)).toBe(true);
    if (!isErr(r)) return;
    expect(r.error.kind).toBe('AccountNotFound');

    // Confirm the original row is unchanged in tenant A's view.
    const stillThere = await withExplicitTenant(
      userDb,
      FINANCIAL_TENANT_A,
      FINANCIAL_USER_A,
      (tx) => findAccountById(tx, acct.id),
    );
    expect(stillThere?.name).toBe('Cash');
  });
});

describe('updateAccount: type-layer guarantees', () => {
  it('rejects code, accountType, parentId, isPostable, currency at compile time', () => {
    type Fields = Parameters<typeof updateAccount>[2];
    expectTypeOf<Fields>().not.toHaveProperty('code');
    expectTypeOf<Fields>().not.toHaveProperty('accountType');
    expectTypeOf<Fields>().not.toHaveProperty('normalBalance');
    expectTypeOf<Fields>().not.toHaveProperty('parentId');
    expectTypeOf<Fields>().not.toHaveProperty('isPostable');
    expectTypeOf<Fields>().not.toHaveProperty('currency');
    expectTypeOf<Fields>().not.toHaveProperty('isActive');
    expectTypeOf<Fields>().not.toHaveProperty('deactivatedAt');
  });
});
