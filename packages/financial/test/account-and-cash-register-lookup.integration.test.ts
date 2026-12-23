import {
  type AccountId,
  type LegalEntityId,
  isOk,
  parseBusinessPremisesCode,
  parseCashRegisterCode,
  parseOib,
  runWithTenantContext,
  unsafeAccountId,
  unsafeCashRegisterId,
} from '@bi/core';
import { type Database, withExplicitTenant } from '@bi/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accountLookup } from '../src/api/account-lookup.js';
import { cashRegisterLookup } from '../src/api/cash-register-lookup.js';
import {
  createBusinessPremises,
  createCashRegister,
  deactivateAccount,
  deactivateBusinessPremises,
  deactivateCashRegister,
} from '../src/index.js';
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

/**
 * `accountLookup` and `cashRegisterLookup` are what the till gets
 * instead of access to the financial module's tables. Like the other
 * lookups they run on the caller's transaction, stay inside its tenant,
 * and report inactive rows rather than hiding them.
 */

const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;
let legalEntityId: LegalEntityId;

const asA = <T>(fn: () => Promise<T>): Promise<T> =>
  runWithTenantContext({ tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A, roles: [] }, fn);
const inA = <T>(fn: Parameters<typeof withExplicitTenant<T>>[3]) =>
  withExplicitTenant(userDb, FINANCIAL_TENANT_A, FINANCIAL_USER_A, fn);
const inB = <T>(fn: Parameters<typeof withExplicitTenant<T>>[3]) =>
  withExplicitTenant(userDb, FINANCIAL_TENANT_B, FINANCIAL_USER_B, fn);

function must<T>(r: { kind: 'ok'; value: T } | { kind: 'err'; error: unknown }, what: string): T {
  if (r.kind !== 'ok') throw new Error(`fixture ${what}: ${JSON.stringify(r.error)}`);
  return r.value;
}

async function account(
  code: string,
  extra: { isPostable?: boolean; currency?: 'USD' } = {},
): Promise<AccountId> {
  const r = await asA(() =>
    createAccount(userDb, {
      legalEntityId,
      code,
      name: `Account ${code}`,
      accountType: 'asset',
      ...extra,
    }),
  );
  return must(r, `account ${code}`).id;
}

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
});
afterAll(async () => {
  await cleanupFinancialTestData(superuserDb);
});
beforeEach(async () => {
  await cleanupFinancialTestData(superuserDb);
  const oib = parseOib('18683136487');
  if (!isOk(oib)) throw new Error('bad fixture OIB');
  const le = await asA(() => createLegalEntity(userDb, { name: 'Lookup Co', oib: oib.value }));
  legalEntityId = must(le, 'legal entity').id;
});

describe('accountLookup.findAccount', () => {
  it('returns what a module needs to judge an account', async () => {
    const cash = await account('1000');
    const rollup = await account('1', { isPostable: false });
    const dollars = await account('1001', { currency: 'USD' });

    expect(await inA((tx) => accountLookup.findAccount(tx, cash))).toEqual({
      id: cash,
      legalEntityId,
      code: '1000',
      name: 'Account 1000',
      accountType: 'asset',
      isActive: true,
      isPostable: true,
      currency: null,
    });
    expect(await inA((tx) => accountLookup.findAccount(tx, rollup))).toMatchObject({
      isPostable: false,
    });
    expect(await inA((tx) => accountLookup.findAccount(tx, dollars))).toMatchObject({
      currency: 'USD',
    });
  });

  it('reports an inactive account rather than hiding it', async () => {
    const cash = await account('1000');
    must(await asA(() => deactivateAccount(userDb, cash)), 'deactivate');

    expect(await inA((tx) => accountLookup.findAccount(tx, cash))).toMatchObject({
      id: cash,
      isActive: false,
    });
  });

  it('finds nothing for an unknown id or from another tenant', async () => {
    const cash = await account('1000');

    expect(
      await inA((tx) => accountLookup.findAccount(tx, unsafeAccountId(UNKNOWN_ID))),
    ).toBeNull();
    expect(await inB((tx) => accountLookup.findAccount(tx, cash))).toBeNull();
  });
});

describe('cashRegisterLookup.findCashRegister', () => {
  async function premisesAndRegister(linkedAccountId?: AccountId) {
    const premisesCode = parseBusinessPremisesCode('POSL1');
    const registerCode = parseCashRegisterCode('2');
    if (!isOk(premisesCode) || !isOk(registerCode)) throw new Error('bad fixture code');
    const premises = must(
      await asA(() =>
        createBusinessPremises(userDb, {
          legalEntityId,
          code: premisesCode.value,
          name: 'Caffe bar Centar',
          address: { street: 'Trg 1', postalCode: '31000', city: 'Osijek', country: 'HR' },
        }),
      ),
      'premises',
    );
    const register = must(
      await asA(() =>
        createCashRegister(userDb, {
          businessPremisesId: premises.id,
          code: registerCode.value,
          name: 'Šank',
          currency: 'EUR',
          ...(linkedAccountId === undefined ? {} : { linkedAccountId }),
        }),
      ),
      'register',
    );
    return { premises, register };
  }

  it('returns the register with the fiscal identity of its premises', async () => {
    const cash = await account('1000');
    const { premises, register } = await premisesAndRegister(cash);

    expect(await inA((tx) => cashRegisterLookup.findCashRegister(tx, register.id))).toEqual({
      id: register.id,
      legalEntityId,
      code: '2',
      name: 'Šank',
      currency: 'EUR',
      linkedAccountId: cash,
      isActive: true,
      businessPremisesId: premises.id,
      premisesCode: 'POSL1',
      // What a receipt printed from the register says of the place.
      premisesName: 'Caffe bar Centar',
      premisesAddress: { street: 'Trg 1', postalCode: '31000', city: 'Osijek', country: 'HR' },
      premisesIsActive: true,
    });
  });

  it('reports a register without a linked account, a closed register and closed premises', async () => {
    const { premises, register } = await premisesAndRegister();
    expect(await inA((tx) => cashRegisterLookup.findCashRegister(tx, register.id))).toMatchObject({
      linkedAccountId: null,
      isActive: true,
      premisesIsActive: true,
    });

    // Closing the premises does not close the register; the lookup says both.
    must(await asA(() => deactivateBusinessPremises(userDb, premises.id)), 'deactivate premises');
    expect(await inA((tx) => cashRegisterLookup.findCashRegister(tx, register.id))).toMatchObject({
      isActive: true,
      premisesIsActive: false,
    });

    must(await asA(() => deactivateCashRegister(userDb, register.id)), 'deactivate register');
    expect(await inA((tx) => cashRegisterLookup.findCashRegister(tx, register.id))).toMatchObject({
      isActive: false,
      premisesIsActive: false,
    });
  });

  it('finds nothing for an unknown id or from another tenant', async () => {
    const { register } = await premisesAndRegister();

    expect(
      await inA((tx) => cashRegisterLookup.findCashRegister(tx, unsafeCashRegisterId(UNKNOWN_ID))),
    ).toBeNull();
    expect(await inB((tx) => cashRegisterLookup.findCashRegister(tx, register.id))).toBeNull();
  });
});
