import { isErr, isOk, parseIban, parseOib, runWithTenantContext } from '@bi/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../src/index.js';
import { createBankAccount } from '../src/services/create-bank-account.js';
import { createLegalEntity } from '../src/services/create-legal-entity.js';
import { deactivateBankAccount } from '../src/services/deactivate-bank-account.js';
import { reactivateBankAccount } from '../src/services/reactivate-bank-account.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_USER_A,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

const OIB_A = mustOib('18683136487');
const IBAN_HR = mustIban('HR1210010051863000160');
function mustOib(input: string) {
  const r = parseOib(input);
  if (!isOk(r)) throw new Error('bad fixture OIB');
  return r.value;
}
function mustIban(input: string) {
  const r = parseIban(input);
  if (!isOk(r)) throw new Error('bad fixture IBAN');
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

async function setupBA() {
  const le = await runWithTenantContext(
    { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
    () => createLegalEntity(userDb, { name: 'Test LE', oib: OIB_A }),
  );
  if (!isOk(le)) throw new Error('le');
  const ba = await runWithTenantContext(
    { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
    () =>
      createBankAccount(userDb, {
        legalEntityId: le.value.id,
        partyId: le.value.basePartyId,
        iban: IBAN_HR,
        bankName: 'PBZ',
        currency: 'EUR',
      }),
  );
  if (!isOk(ba)) throw new Error('ba');
  return ba.value;
}

describe('deactivateBankAccount', () => {
  it('flips is_active and sets deactivated_at; appends lifecycle_history', async () => {
    const ba = await setupBA();
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateBankAccount(userDb, ba.id, 'closed at bank'),
    );
    if (!isOk(result)) throw new Error(`unexpected err: ${JSON.stringify(result.error)}`);
    expect(result.value.isActive).toBe(false);
    expect(result.value.deactivatedAt).not.toBeNull();
    const history = result.value.metadata.lifecycle_history;
    expect(Array.isArray(history)).toBe(true);
    if (Array.isArray(history)) {
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({ event: 'deactivate', reason: 'closed at bank' });
    }
  });

  it('idempotent: second deactivate without reason is a true no-op', async () => {
    const ba = await setupBA();
    const r1 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateBankAccount(userDb, ba.id, 'first'),
    );
    if (!isOk(r1)) throw new Error('r1');
    const r2 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateBankAccount(userDb, ba.id),
    );
    if (!isOk(r2)) throw new Error('r2');
    const history = r2.value.metadata.lifecycle_history;
    expect(Array.isArray(history)).toBe(true);
    if (Array.isArray(history)) {
      // Only the first deactivation appended an entry; the second was a true no-op.
      expect(history).toHaveLength(1);
    }
  });

  it('idempotent + auditable: second deactivate WITH reason appends a history entry', async () => {
    const ba = await setupBA();
    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateBankAccount(userDb, ba.id, 'first'),
    );
    const r2 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateBankAccount(userDb, ba.id, 'second attempt'),
    );
    if (!isOk(r2)) throw new Error('r2');
    const history = r2.value.metadata.lifecycle_history;
    if (Array.isArray(history)) {
      expect(history).toHaveLength(2);
    }
  });

  it('BankAccountNotFound for unknown id', async () => {
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateBankAccount(userDb, '00000000-0000-0000-0000-000000000aaa' as never),
    );
    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.kind).toBe('BankAccountNotFound');
  });
});

describe('reactivateBankAccount', () => {
  it('flips is_active back; appends lifecycle_history', async () => {
    const ba = await setupBA();
    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateBankAccount(userDb, ba.id),
    );
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => reactivateBankAccount(userDb, ba.id, 'reopened'),
    );
    if (!isOk(result)) throw new Error(`unexpected err: ${JSON.stringify(result.error)}`);
    expect(result.value.isActive).toBe(true);
    expect(result.value.deactivatedAt).toBeNull();
    const history = result.value.metadata.lifecycle_history;
    if (Array.isArray(history)) {
      expect(history).toHaveLength(2);
      expect(history[1]).toMatchObject({ event: 'reactivate', reason: 'reopened' });
    }
  });

  it('idempotent on already-active', async () => {
    const ba = await setupBA();
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => reactivateBankAccount(userDb, ba.id),
    );
    if (!isOk(result)) throw new Error('reactivate');
    expect(result.value.isActive).toBe(true);
    const history = result.value.metadata.lifecycle_history;
    expect(history).toBeUndefined();
  });

  it('BankAccountNotFound for unknown id', async () => {
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => reactivateBankAccount(userDb, '00000000-0000-0000-0000-000000000aaa' as never),
    );
    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.kind).toBe('BankAccountNotFound');
  });
});
