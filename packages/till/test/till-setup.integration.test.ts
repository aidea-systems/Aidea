import { isErr, isOk, unsafeAccountId, unsafeCashRegisterId, unsafeTillRegisterId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { deactivateAccount, deactivateCashRegister } from '@bi/financial';
import { deactivateBusinessUnit } from '@bi/org';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type TillDeps,
  attachTillRegister,
  deactivateTillRegister,
  describeTillRegisters,
  findTillRegisterById,
  findTillSettings,
  reactivateTillRegister,
  setRegisterFirstNumber,
  setTillSettings,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import { TILL_TENANT_A, cleanupTillTestData, ensureTestTenants } from './helpers/test-tenants.js';
import {
  OIB_OTHER_COMPANY,
  type TestClock,
  UNKNOWN_ID,
  type Venue,
  account,
  asA,
  asB,
  businessUnit,
  cashRegister,
  legalEntity,
  premises,
  testClock,
  tillDeps,
  venue,
} from './helpers/venue.js';

/**
 * Setting a till up, against the real database: where a unit's sales go
 * in the ledger, which registers it sells from, and the first receipt
 * number of a year. Selling is in receipts.integration.test.ts.
 */

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;
let clock: TestClock;
let deps: TillDeps;
let v: Venue;

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
});

afterAll(async () => {
  await cleanupTillTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupTillTestData(superuserDb);
  clock = testClock('2026-12-08T10:00:00.000Z');
  deps = tillDeps(clock);
  v = await venue(userDb, clock);
});

const inA = <T>(fn: Parameters<typeof withTenantTx<T>>[1]) => asA(() => withTenantTx(userDb, fn));

describe('till settings', () => {
  it('stores the four accounts of a unit and reads them back', async () => {
    const settings = await inA((tx) => findTillSettings(tx, v.cafe));
    expect(settings).toMatchObject({
      businessUnitId: v.cafe,
      tenantId: TILL_TENANT_A,
      legalEntityId: v.company,
      revenueAccountId: v.accounts.revenue,
      vatAccountId: v.accounts.vat,
      consumptionTaxAccountId: v.accounts.consumptionTax,
      cardReceivablesAccountId: v.accounts.cardReceivables,
    });
  });

  it('is absent for a unit that was never set up', async () => {
    const restaurant = await businessUnit(userDb, asA, v.company, 'Restoran');
    expect(await inA((tx) => findTillSettings(tx, restaurant))).toBeNull();
  });

  it('replaces the accounts of a unit that already has settings, keeping one row', async () => {
    const otherRevenue = await account(userDb, asA, v.company, '7510', 'revenue');
    const before = await inA((tx) => findTillSettings(tx, v.cafe));

    const r = await asA(() =>
      setTillSettings(userDb, deps, {
        businessUnitId: v.cafe,
        revenueAccountId: otherRevenue,
        vatAccountId: v.accounts.vat,
        consumptionTaxAccountId: v.accounts.consumptionTax,
        cardReceivablesAccountId: v.accounts.cardReceivables,
      }),
    );
    expect(isOk(r) && r.value.revenueAccountId).toBe(otherRevenue);
    expect(isOk(r) && r.value.createdAt).toEqual(before?.createdAt);

    const rows = await superuserDb.execute(
      sql`select count(*)::int as n from app.till_settings where business_unit_id = ${v.cafe}`,
    );
    expect(rows[0]).toEqual({ n: 1 });
  });

  it('refuses an account that is missing, of another company, inactive or not postable', async () => {
    const base = {
      businessUnitId: v.cafe,
      revenueAccountId: v.accounts.revenue,
      vatAccountId: v.accounts.vat,
      consumptionTaxAccountId: v.accounts.consumptionTax,
      cardReceivablesAccountId: v.accounts.cardReceivables,
    };

    const unknown = unsafeAccountId(UNKNOWN_ID);
    const missing = await asA(() =>
      setTillSettings(userDb, deps, { ...base, vatAccountId: unknown }),
    );
    expect(isErr(missing) && missing.error).toEqual({
      kind: 'TillAccountNotFound',
      role: 'vat',
      accountId: unknown,
    });

    const otherCompany = await legalEntity(userDb, asA, 'Drugo d.o.o.', OIB_OTHER_COMPANY);
    const foreign = await account(userDb, asA, otherCompany, '7500', 'revenue');
    const elsewhere = await asA(() =>
      setTillSettings(userDb, deps, { ...base, revenueAccountId: foreign }),
    );
    expect(isErr(elsewhere) && elsewhere.error).toEqual({
      kind: 'TillAccountNotFound',
      role: 'revenue',
      accountId: foreign,
    });

    const rollup = await account(userDb, asA, v.company, '24', 'liability', { isPostable: false });
    const notPostable = await asA(() =>
      setTillSettings(userDb, deps, { ...base, consumptionTaxAccountId: rollup }),
    );
    expect(isErr(notPostable) && notPostable.error).toEqual({
      kind: 'TillAccountNotPostable',
      role: 'consumptionTax',
      accountId: rollup,
    });

    const closed = await account(userDb, asA, v.company, '1210', 'asset');
    expect(isOk(await asA(() => deactivateAccount(userDb, closed)))).toBe(true);
    const inactive = await asA(() =>
      setTillSettings(userDb, deps, { ...base, cardReceivablesAccountId: closed }),
    );
    expect(isErr(inactive) && inactive.error).toEqual({
      kind: 'TillAccountInactive',
      role: 'cardReceivables',
      accountId: closed,
    });

    // None of the refusals changed anything.
    expect(await inA((tx) => findTillSettings(tx, v.cafe))).toMatchObject(base);
  });

  it('refuses an account of the wrong type for its role', async () => {
    const base = {
      businessUnitId: v.cafe,
      revenueAccountId: v.accounts.revenue,
      vatAccountId: v.accounts.vat,
      consumptionTaxAccountId: v.accounts.consumptionTax,
      cardReceivablesAccountId: v.accounts.cardReceivables,
    };

    // Tax credited to a revenue account would be shown as takings.
    const taxAsRevenue = await asA(() =>
      setTillSettings(userDb, deps, { ...base, vatAccountId: v.accounts.revenue }),
    );
    expect(isErr(taxAsRevenue) && taxAsRevenue.error).toEqual({
      kind: 'TillAccountWrongType',
      role: 'vat',
      accountId: v.accounts.revenue,
      expected: 'liability',
      actual: 'revenue',
    });

    // Revenue credited to anything else would not be shown at all.
    const revenueAsLiability = await asA(() =>
      setTillSettings(userDb, deps, { ...base, revenueAccountId: v.accounts.vat }),
    );
    expect(isErr(revenueAsLiability) && revenueAsLiability.error).toMatchObject({
      kind: 'TillAccountWrongType',
      role: 'revenue',
      expected: 'revenue',
      actual: 'liability',
    });

    const cardAsLiability = await asA(() =>
      setTillSettings(userDb, deps, { ...base, cardReceivablesAccountId: v.accounts.vat }),
    );
    expect(isErr(cardAsLiability) && cardAsLiability.error).toMatchObject({
      kind: 'TillAccountWrongType',
      role: 'cardReceivables',
      expected: 'asset',
    });

    const pnpAsAsset = await asA(() =>
      setTillSettings(userDb, deps, { ...base, consumptionTaxAccountId: v.accounts.cash }),
    );
    expect(isErr(pnpAsAsset) && pnpAsAsset.error).toMatchObject({
      kind: 'TillAccountWrongType',
      role: 'consumptionTax',
      expected: 'liability',
    });
  });

  it('refuses a unit that is unknown, closed, or in another tenant', async () => {
    const input = {
      businessUnitId: v.cafe,
      revenueAccountId: v.accounts.revenue,
      vatAccountId: v.accounts.vat,
      consumptionTaxAccountId: v.accounts.consumptionTax,
      cardReceivablesAccountId: v.accounts.cardReceivables,
    };

    const otherTenant = await asB(() => setTillSettings(userDb, deps, input));
    expect(isErr(otherTenant) && otherTenant.error).toEqual({
      kind: 'BusinessUnitNotFound',
      businessUnitId: v.cafe,
    });

    expect(isOk(await asA(() => deactivateBusinessUnit(userDb, v.cafe)))).toBe(true);
    const closed = await asA(() => setTillSettings(userDb, deps, input));
    expect(isErr(closed) && closed.error).toEqual({
      kind: 'BusinessUnitInactive',
      businessUnitId: v.cafe,
    });
  });
});

describe('till registers', () => {
  it('attaches a cash register to a unit and describes it with what a screen needs', async () => {
    const described = await inA((tx) =>
      describeTillRegisters(tx, deps, v.cafe, { includeInactive: false }),
    );
    expect(described).toHaveLength(1);
    expect(described[0]).toMatchObject({
      register: {
        id: v.register.id,
        tenantId: TILL_TENANT_A,
        businessUnitId: v.cafe,
        legalEntityId: v.company,
        cashRegisterId: v.cashRegisterId,
        isActive: true,
        deactivatedAt: null,
      },
      cashRegister: {
        id: v.cashRegisterId,
        code: '1',
        premisesCode: 'POSL1',
        currency: 'EUR',
        linkedAccountId: v.accounts.cash,
        isActive: true,
        premisesIsActive: true,
      },
      years: [],
    });
  });

  it('lets a unit have several registers, listed oldest first', async () => {
    const second = await cashRegister(userDb, asA, v.premisesId, '2', v.accounts.cash);
    const attached = await asA(() =>
      attachTillRegister(userDb, deps, { businessUnitId: v.cafe, cashRegisterId: second }),
    );
    expect(isOk(attached)).toBe(true);

    const described = await inA((tx) =>
      describeTillRegisters(tx, deps, v.cafe, { includeInactive: false }),
    );
    expect(described.map((d) => d.cashRegister.code)).toEqual(['1', '2']);
  });

  it('refuses a cash register that is missing, of another company, or inactive', async () => {
    const unknown = unsafeCashRegisterId(UNKNOWN_ID);
    const missing = await asA(() =>
      attachTillRegister(userDb, deps, { businessUnitId: v.cafe, cashRegisterId: unknown }),
    );
    expect(isErr(missing) && missing.error).toEqual({
      kind: 'CashRegisterNotFound',
      cashRegisterId: unknown,
    });

    const otherCompany = await legalEntity(userDb, asA, 'Drugo d.o.o.', OIB_OTHER_COMPANY);
    const otherPremises = await premises(userDb, asA, otherCompany, 'POSL9');
    const foreign = await cashRegister(userDb, asA, otherPremises, '1', null);
    const elsewhere = await asA(() =>
      attachTillRegister(userDb, deps, { businessUnitId: v.cafe, cashRegisterId: foreign }),
    );
    expect(isErr(elsewhere) && elsewhere.error).toEqual({
      kind: 'CashRegisterNotFound',
      cashRegisterId: foreign,
    });

    const retired = await cashRegister(userDb, asA, v.premisesId, '7', v.accounts.cash);
    expect(isOk(await asA(() => deactivateCashRegister(userDb, retired)))).toBe(true);
    const inactive = await asA(() =>
      attachTillRegister(userDb, deps, { businessUnitId: v.cafe, cashRegisterId: retired }),
    );
    expect(isErr(inactive) && inactive.error).toEqual({
      kind: 'CashRegisterInactive',
      cashRegisterId: retired,
    });
  });

  it('attaches a cash register once, for good: not twice, not to another unit, not after deactivation', async () => {
    const again = await asA(() =>
      attachTillRegister(userDb, deps, {
        businessUnitId: v.cafe,
        cashRegisterId: v.cashRegisterId,
      }),
    );
    expect(isErr(again) && again.error).toEqual({
      kind: 'CashRegisterAlreadyAttached',
      cashRegisterId: v.cashRegisterId,
    });

    const restaurant = await businessUnit(userDb, asA, v.company, 'Restoran');
    const elsewhere = await asA(() =>
      attachTillRegister(userDb, deps, {
        businessUnitId: restaurant,
        cashRegisterId: v.cashRegisterId,
      }),
    );
    expect(isErr(elsewhere) && elsewhere.error).toMatchObject({
      kind: 'CashRegisterAlreadyAttached',
    });

    expect(isOk(await asA(() => deactivateTillRegister(userDb, deps, v.cafe, v.register.id)))).toBe(
      true,
    );
    const afterDeactivation = await asA(() =>
      attachTillRegister(userDb, deps, {
        businessUnitId: restaurant,
        cashRegisterId: v.cashRegisterId,
      }),
    );
    expect(isErr(afterDeactivation) && afterDeactivation.error).toMatchObject({
      kind: 'CashRegisterAlreadyAttached',
    });
  });

  it('deactivates and reactivates idempotently, keeping a history when a reason is given', async () => {
    const off = await asA(() =>
      deactivateTillRegister(userDb, deps, v.cafe, v.register.id, 'broken drawer'),
    );
    expect(isOk(off) && off.value.isActive).toBe(false);
    if (!isOk(off)) return;
    const deactivatedAt = off.value.deactivatedAt;
    expect(deactivatedAt).toBeInstanceOf(Date);

    // Again without a reason: nothing changes, not even updated_at.
    const offAgain = await asA(() => deactivateTillRegister(userDb, deps, v.cafe, v.register.id));
    expect(isOk(offAgain) && offAgain.value).toEqual(off.value);

    // The default listing leaves it out; asking for inactive ones shows it.
    expect(
      await inA((tx) => describeTillRegisters(tx, deps, v.cafe, { includeInactive: false })),
    ).toEqual([]);
    expect(
      await inA((tx) => describeTillRegisters(tx, deps, v.cafe, { includeInactive: true })),
    ).toHaveLength(1);

    const on = await asA(() =>
      reactivateTillRegister(userDb, deps, v.cafe, v.register.id, 'repaired'),
    );
    expect(isOk(on) && on.value).toMatchObject({ isActive: true, deactivatedAt: null });
    expect(isOk(on) && on.value.metadata.lifecycle_history).toMatchObject([
      { event: 'deactivate', reason: 'broken drawer' },
      { event: 'reactivate', reason: 'repaired' },
    ]);
  });

  it('does not find a register through another unit or another tenant', async () => {
    const restaurant = await businessUnit(userDb, asA, v.company, 'Restoran');
    expect(await inA((tx) => findTillRegisterById(tx, restaurant, v.register.id))).toBeNull();

    const viaOtherUnit = await asA(() =>
      deactivateTillRegister(userDb, deps, restaurant, v.register.id),
    );
    expect(isErr(viaOtherUnit) && viaOtherUnit.error).toEqual({
      kind: 'TillRegisterNotFound',
      id: v.register.id,
    });

    const viaOtherTenant = await asB(() =>
      deactivateTillRegister(userDb, deps, v.cafe, v.register.id),
    );
    expect(isErr(viaOtherTenant) && viaOtherTenant.error).toMatchObject({
      kind: 'BusinessUnitNotFound',
    });
  });
});

describe('the first number of a year', () => {
  it('can be set and set again while the register has issued nothing that year', async () => {
    const first = await asA(() =>
      setRegisterFirstNumber(userDb, deps, {
        businessUnitId: v.cafe,
        tillRegisterId: v.register.id,
        year: 2026,
        firstNumber: 4712,
      }),
    );
    expect(isOk(first) && first.value).toEqual({
      tillRegisterId: v.register.id,
      year: 2026,
      firstNumber: 4712,
    });

    const changed = await asA(() =>
      setRegisterFirstNumber(userDb, deps, {
        businessUnitId: v.cafe,
        tillRegisterId: v.register.id,
        year: 2026,
        firstNumber: 1,
      }),
    );
    expect(isOk(changed) && changed.value.firstNumber).toBe(1);

    const other = await asA(() =>
      setRegisterFirstNumber(userDb, deps, {
        businessUnitId: v.cafe,
        tillRegisterId: v.register.id,
        year: 2027,
        firstNumber: 100,
      }),
    );
    expect(isOk(other)).toBe(true);

    const described = await inA((tx) =>
      describeTillRegisters(tx, deps, v.cafe, { includeInactive: false }),
    );
    expect(described[0]?.years).toEqual([
      { tillRegisterId: v.register.id, year: 2026, firstNumber: 1 },
      { tillRegisterId: v.register.id, year: 2027, firstNumber: 100 },
    ]);
  });

  it('refuses a year or a number that makes no sense', async () => {
    const set = (year: number, firstNumber: number) =>
      asA(() =>
        setRegisterFirstNumber(userDb, deps, {
          businessUnitId: v.cafe,
          tillRegisterId: v.register.id,
          year,
          firstNumber,
        }),
      );

    for (const year of [1999, 10000, 2026.5, Number.NaN]) {
      const r = await set(year, 1);
      expect(isErr(r) && r.error.kind).toBe('InvalidNumberYear');
    }
    for (const firstNumber of [0, -1, 1.5, 1_000_000_001]) {
      const r = await set(2026, firstNumber);
      expect(isErr(r) && r.error.kind).toBe('InvalidFirstNumber');
    }
    expect(isOk(await set(2026, 1_000_000_000))).toBe(true);
  });

  it('refuses a register that is not this unit’s', async () => {
    const unknown = unsafeTillRegisterId(UNKNOWN_ID);
    const r = await asA(() =>
      setRegisterFirstNumber(userDb, deps, {
        businessUnitId: v.cafe,
        tillRegisterId: unknown,
        year: 2026,
        firstNumber: 5,
      }),
    );
    expect(isErr(r) && r.error).toEqual({ kind: 'TillRegisterNotFound', id: unknown });
  });
});

describe('till migration 0000: what the database itself refuses in the setup tables', () => {
  it('refuses till settings whose account belongs to another company', async () => {
    const otherCompany = await legalEntity(userDb, asA, 'Drugo d.o.o.', OIB_OTHER_COMPANY);
    const foreign = await account(userDb, asA, otherCompany, '7500', 'revenue');
    const restaurant = await businessUnit(userDb, asA, v.company, 'Restoran');

    await expect(
      inA((tx) =>
        tx.execute(sql`
          insert into app.till_settings (
            business_unit_id, tenant_id, legal_entity_id, revenue_account_id, vat_account_id,
            consumption_tax_account_id, card_receivables_account_id
          ) values (
            ${restaurant}, ${TILL_TENANT_A}, ${v.company}, ${foreign}, ${v.accounts.vat},
            ${v.accounts.consumptionTax}, ${v.accounts.cardReceivables}
          )
        `),
      ),
    ).rejects.toMatchObject({
      code: '23503',
      constraint_name: 'till_settings_revenue_account_in_legal_entity_fk',
    });
  });

  it('refuses a till register whose cash register belongs to another company', async () => {
    const otherCompany = await legalEntity(userDb, asA, 'Drugo d.o.o.', OIB_OTHER_COMPANY);
    const otherPremises = await premises(userDb, asA, otherCompany, 'POSL9');
    const foreign = await cashRegister(userDb, asA, otherPremises, '1', null);

    await expect(
      inA((tx) =>
        tx.execute(sql`
          insert into app.till_registers (tenant_id, business_unit_id, legal_entity_id, cash_register_id)
          values (${TILL_TENANT_A}, ${v.cafe}, ${v.company}, ${foreign})
        `),
      ),
    ).rejects.toMatchObject({
      code: '23503',
      constraint_name: 'till_registers_cash_register_in_legal_entity_fk',
    });
  });

  it('refuses a first number of zero and a year out of range', async () => {
    const insert = (year: number, firstNumber: number) =>
      inA((tx) =>
        tx.execute(sql`
          insert into app.till_register_years (tenant_id, till_register_id, number_year, first_number)
          values (${TILL_TENANT_A}, ${v.register.id}, ${year}, ${firstNumber})
        `),
      );
    await expect(insert(2026, 0)).rejects.toMatchObject({
      constraint_name: 'till_register_years_first_number_check',
    });
    await expect(insert(1999, 1)).rejects.toMatchObject({
      constraint_name: 'till_register_years_number_year_check',
    });
  });

  it('gives the application roles no DELETE on the setup tables', async () => {
    for (const table of ['till_settings', 'till_registers', 'till_register_years']) {
      await expect(
        inA((tx) => tx.execute(sql.raw(`delete from app.${table}`))),
      ).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('hides one tenant’s setup from another', async () => {
    expect(
      isOk(
        await asA(() =>
          setRegisterFirstNumber(userDb, deps, {
            businessUnitId: v.cafe,
            tillRegisterId: v.register.id,
            year: 2026,
            firstNumber: 9,
          }),
        ),
      ),
    ).toBe(true);

    for (const table of ['till_settings', 'till_registers', 'till_register_years']) {
      const mine = await inA((tx) => tx.execute(sql.raw(`select 1 from app.${table}`)));
      expect(mine.length, table).toBeGreaterThan(0);
      const theirs = await asB(() =>
        withTenantTx(userDb, (tx) => tx.execute(sql.raw(`select 1 from app.${table}`))),
      );
      expect(theirs.length, table).toBe(0);
    }

    // And tenant B cannot write a row into tenant A.
    await expect(
      asB(() =>
        withTenantTx(userDb, (tx) =>
          tx.execute(sql`
            insert into app.till_register_years (tenant_id, till_register_id, number_year, first_number)
            values (${TILL_TENANT_A}, ${v.register.id}, 2028, 1)
          `),
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
