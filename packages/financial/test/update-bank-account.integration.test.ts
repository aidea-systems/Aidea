import { isErr, isOk, parseIban, parseOib, runWithTenantContext, unsafeAccountId } from '@bi/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../src/index.js';
import { createAccount } from '../src/services/create-account.js';
import { createBankAccount } from '../src/services/create-bank-account.js';
import { createLegalEntity } from '../src/services/create-legal-entity.js';
import { deactivateBankAccount } from '../src/services/deactivate-bank-account.js';
import { updateBankAccount } from '../src/services/update-bank-account.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_USER_A,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

const OIB_A = mustOib('18683136487');
const OIB_B = mustOib('12345678903');
const IBAN_HR = mustIban('HR1210010051863000160');

function mustOib(input: string) {
  const r = parseOib(input);
  if (!isOk(r)) throw new Error(`Test fixture OIB ${input} is invalid`);
  return r.value;
}
function mustIban(input: string) {
  const r = parseIban(input);
  if (!isOk(r)) throw new Error(`Test fixture IBAN ${input} is invalid`);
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

async function setupLE(name = 'Test LE', oib = OIB_A) {
  const r = await runWithTenantContext(
    { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
    () => createLegalEntity(userDb, { name, oib }),
  );
  if (!isOk(r)) throw new Error(`setupLE failed: ${JSON.stringify(r.error)}`);
  return r.value;
}
async function setupAccount(
  legalEntityId: ReturnType<typeof unsafeAccountId> | string,
  code: string,
  currency: 'EUR' | 'USD' | 'GBP' | 'CHF' | 'HRK' | null = 'EUR',
) {
  const r = await runWithTenantContext(
    { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
    () =>
      createAccount(userDb, {
        legalEntityId: legalEntityId as never,
        code,
        name: `Account ${code}`,
        accountType: 'asset',
        ...(currency !== null ? { currency } : {}),
      }),
  );
  if (!isOk(r)) throw new Error(`setupAccount failed: ${JSON.stringify(r.error)}`);
  return r.value;
}

async function setupBA(
  legalEntityId: string,
  partyId: string,
  overrides: Partial<{
    linkedAccountId: ReturnType<typeof unsafeAccountId> | string;
    bankName: string;
    swift: string | null;
    currency: 'EUR' | 'USD' | 'GBP' | 'CHF' | 'HRK';
  }> = {},
) {
  const r = await runWithTenantContext(
    { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
    () =>
      createBankAccount(userDb, {
        legalEntityId: legalEntityId as never,
        partyId: partyId as never,
        iban: IBAN_HR,
        bankName: overrides.bankName ?? 'PBZ',
        currency: overrides.currency ?? 'EUR',
        ...(overrides.swift !== undefined ? { swift: overrides.swift ?? '' } : {}),
        ...(overrides.linkedAccountId !== undefined
          ? { linkedAccountId: overrides.linkedAccountId as never }
          : {}),
      }),
  );
  if (!isOk(r)) throw new Error(`setupBA failed: ${JSON.stringify(r.error)}`);
  return r.value;
}

describe('updateBankAccount: happy paths', () => {
  it('updates bankName + swift', async () => {
    const le = await setupLE();
    const ba = await setupBA(le.id, le.basePartyId);
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateBankAccount(userDb, ba.id, { bankName: 'PBZ Renamed', swift: 'PBZGHR2X' }),
    );
    if (!isOk(result)) throw new Error(`unexpected err: ${JSON.stringify(result.error)}`);
    expect(result.value.bankName).toBe('PBZ Renamed');
    expect(result.value.swift).toBe('PBZGHR2X');
  });

  it('empty patch is idempotent (returns current state)', async () => {
    const le = await setupLE();
    const ba = await setupBA(le.id, le.basePartyId);
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateBankAccount(userDb, ba.id, {}),
    );
    if (!isOk(result)) throw new Error(`unexpected err: ${JSON.stringify(result.error)}`);
    expect(result.value.id).toBe(ba.id);
  });

  it('jsonb adapter_config replaces wholesale (not merges)', async () => {
    const le = await setupLE();
    const r1 = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        createBankAccount(userDb, {
          legalEntityId: le.id,
          partyId: le.basePartyId,
          iban: IBAN_HR,
          bankName: 'PBZ',
          currency: 'EUR',
          adapterConfig: { a: 1, b: 2 },
        }),
    );
    if (!isOk(r1)) throw new Error('create failed');
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateBankAccount(userDb, r1.value.id, { adapterConfig: { c: 3 } }),
    );
    if (!isOk(result)) throw new Error('update failed');
    expect(result.value.adapterConfig).toEqual({ c: 3 });
  });

  it('null → set linkedAccountId is allowed (with same-LE same-currency Account)', async () => {
    const le = await setupLE();
    const account = await setupAccount(le.id, '1020', 'EUR');
    const ba = await setupBA(le.id, le.basePartyId); // currency EUR, no link

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateBankAccount(userDb, ba.id, { linkedAccountId: account.id }),
    );
    if (!isOk(result)) throw new Error(`unexpected err: ${JSON.stringify(result.error)}`);
    expect(result.value.linkedAccountId).toBe(account.id);
  });

  it('null → set linkedAccountId is allowed when Account has currency=null', async () => {
    const le = await setupLE();
    const account = await setupAccount(le.id, '1020', null); // multi-currency
    const ba = await setupBA(le.id, le.basePartyId, { currency: 'USD' });

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateBankAccount(userDb, ba.id, { linkedAccountId: account.id }),
    );
    expect(isOk(result)).toBe(true);
  });

  it('set → null linkedAccountId is allowed (unlinking)', async () => {
    const le = await setupLE();
    const account = await setupAccount(le.id, '1020', 'EUR');
    const ba = await setupBA(le.id, le.basePartyId, { linkedAccountId: account.id });
    expect(ba.linkedAccountId).toBe(account.id);

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateBankAccount(userDb, ba.id, { linkedAccountId: null }),
    );
    if (!isOk(result)) throw new Error(`unexpected err: ${JSON.stringify(result.error)}`);
    expect(result.value.linkedAccountId).toBeNull();
  });

  it('set → same linkedAccountId is a no-op', async () => {
    const le = await setupLE();
    const account = await setupAccount(le.id, '1020', 'EUR');
    const ba = await setupBA(le.id, le.basePartyId, { linkedAccountId: account.id });

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateBankAccount(userDb, ba.id, { linkedAccountId: account.id }),
    );
    expect(isOk(result)).toBe(true);
  });
});

describe('updateBankAccount: error variants', () => {
  it('BankAccountNotFound for unknown id', async () => {
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        updateBankAccount(userDb, '00000000-0000-0000-0000-000000000aaa' as never, {
          bankName: 'X',
        }),
    );
    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.kind).toBe('BankAccountNotFound');
  });

  it('CannotUpdateInactiveBankAccount after deactivate', async () => {
    const le = await setupLE();
    const ba = await setupBA(le.id, le.basePartyId);
    await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => deactivateBankAccount(userDb, ba.id),
    );
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateBankAccount(userDb, ba.id, { bankName: 'X' }),
    );
    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.kind).toBe('CannotUpdateInactiveBankAccount');
  });

  it('LinkedAccountNotFound for unknown account id on null → set', async () => {
    const le = await setupLE();
    const ba = await setupBA(le.id, le.basePartyId);
    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () =>
        updateBankAccount(userDb, ba.id, {
          linkedAccountId: unsafeAccountId('00000000-0000-0000-0000-000000000bbb'),
        }),
    );
    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.kind).toBe('LinkedAccountNotFound');
  });

  it('LinkedAccountInDifferentLegalEntity when Account is in another LE', async () => {
    const leA = await setupLE();
    const leB = await setupLE('LE B', OIB_B);
    const accountB = await setupAccount(leB.id, '1020', 'EUR');
    const ba = await setupBA(leA.id, leA.basePartyId);

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateBankAccount(userDb, ba.id, { linkedAccountId: accountB.id }),
    );
    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.kind).toBe('LinkedAccountInDifferentLegalEntity');
  });

  it('LinkedAccountCurrencyMismatch when Account has different non-null currency', async () => {
    const le = await setupLE();
    const account = await setupAccount(le.id, '1020', 'EUR');
    const ba = await setupBA(le.id, le.basePartyId, { currency: 'USD' });

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateBankAccount(userDb, ba.id, { linkedAccountId: account.id }),
    );
    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.kind).toBe('LinkedAccountCurrencyMismatch');
  });

  it('LinkedAccountAlreadySet when set → different non-null', async () => {
    const le = await setupLE();
    const account1 = await setupAccount(le.id, '1020', 'EUR');
    const account2 = await setupAccount(le.id, '1021', 'EUR');
    const ba = await setupBA(le.id, le.basePartyId, { linkedAccountId: account1.id });

    const result = await runWithTenantContext(
      { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] },
      () => updateBankAccount(userDb, ba.id, { linkedAccountId: account2.id }),
    );
    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.kind).toBe('LinkedAccountAlreadySet');
  });
});
