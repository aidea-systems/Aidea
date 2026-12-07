import {
  type BusinessPremisesCode,
  type BusinessPremisesId,
  type CashRegisterCode,
  type CashRegisterId,
  isErr,
  isOk,
  money,
  parseBusinessPremisesCode,
  parseCashRegisterCode,
  unsafeAccountId,
  unsafeBusinessPremisesId,
  unsafeCashRegisterId,
  unsafeLegalEntityId,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { PostTransactionInput } from '@bi/financial-api';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type BusinessPremises,
  type CashRegister,
  createBusinessPremises,
  createCashRegister,
  deactivateBusinessPremises,
  deactivateCashRegister,
  findBusinessPremisesById,
  findCashRegisterById,
  listBusinessPremises,
  listCashRegisters,
  reactivateBusinessPremises,
  reactivateCashRegister,
  updateBusinessPremises,
  updateCashRegister,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  ACTOR_A,
  ACTOR_B,
  type Actor,
  type Ledger,
  OIB_TWO,
  as,
  countLedgerRows,
  day,
  post,
  postOk,
  reverse,
  setupLedger,
} from './helpers/ledger-fixture.js';
import {
  FINANCIAL_TENANT_A,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

const MISSING_UUID = '00000000-0000-0000-0000-0000000000aa';
const ADDRESS = { street: 'Ilica 1', postalCode: '10000', city: 'Zagreb', country: 'HR' };

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;
let ledger: Ledger;

function premisesCode(value: string): BusinessPremisesCode {
  const r = parseBusinessPremisesCode(value);
  if (!isOk(r)) throw new Error(`fixture premises code ${value} is invalid`);
  return r.value;
}

function registerCode(value: string): CashRegisterCode {
  const r = parseCashRegisterCode(value);
  if (!isOk(r)) throw new Error(`fixture register code ${value} is invalid`);
  return r.value;
}

async function premisesOk(
  overrides: Partial<Parameters<typeof createBusinessPremises>[1]> = {},
  actor: Actor = ACTOR_A,
): Promise<BusinessPremises> {
  const r = await as(actor, () =>
    createBusinessPremises(userDb, {
      legalEntityId: ledger.legalEntityId,
      code: premisesCode('POSL1'),
      name: 'Caffe bar Centar',
      address: ADDRESS,
      ...overrides,
    }),
  );
  if (!isOk(r)) throw new Error(`premisesOk: ${JSON.stringify(r.error)}`);
  return r.value;
}

async function registerOk(
  businessPremisesId: BusinessPremisesId,
  overrides: Partial<Parameters<typeof createCashRegister>[1]> = {},
  actor: Actor = ACTOR_A,
): Promise<CashRegister> {
  const r = await as(actor, () =>
    createCashRegister(userDb, {
      businessPremisesId,
      code: registerCode('1'),
      name: 'Šank',
      currency: 'EUR',
      ...overrides,
    }),
  );
  if (!isOk(r)) throw new Error(`registerOk: ${JSON.stringify(r.error)}`);
  return r.value;
}

const findPremises = (id: BusinessPremisesId, actor: Actor = ACTOR_A) =>
  as(actor, () => withTenantTx(userDb, (tx) => findBusinessPremisesById(tx, id)));

const findRegister = (id: CashRegisterId, actor: Actor = ACTOR_A) =>
  as(actor, () => withTenantTx(userDb, (tx) => findCashRegisterById(tx, id)));

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
});

afterAll(async () => {
  await cleanupFinancialTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupFinancialTestData(superuserDb);
  ledger = await setupLedger(userDb);
});

// ---------------------------------------------------------------------------
// Business premises
// ---------------------------------------------------------------------------

describe('createBusinessPremises', () => {
  it('records a premises with its code and address', async () => {
    const r = await as(ACTOR_A, () =>
      createBusinessPremises(userDb, {
        legalEntityId: ledger.legalEntityId,
        code: premisesCode('POSL1'),
        name: 'Caffe bar Centar',
        address: ADDRESS,
        metadata: { note: 'terasa' },
      }),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;

    expect(r.value).toMatchObject({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: ledger.legalEntityId,
      code: 'POSL1',
      name: 'Caffe bar Centar',
      address: ADDRESS,
      isActive: true,
      deactivatedAt: null,
      metadata: { note: 'terasa' },
    });
    expect(await findPremises(r.value.id)).toEqual(r.value);
  });

  it('reports a legal entity that is missing or in another tenant as not found', async () => {
    const missing = unsafeLegalEntityId(MISSING_UUID);
    const r = await as(ACTOR_A, () =>
      createBusinessPremises(userDb, {
        legalEntityId: missing,
        code: premisesCode('POSL1'),
        name: 'x',
        address: ADDRESS,
      }),
    );
    expect(isErr(r) && r.error).toEqual({ kind: 'LegalEntityNotFound', legalEntityId: missing });

    const fromB = await as(ACTOR_B, () =>
      createBusinessPremises(userDb, {
        legalEntityId: ledger.legalEntityId,
        code: premisesCode('POSL1'),
        name: 'x',
        address: ADDRESS,
      }),
    );
    expect(isErr(fromB) && fromB.error.kind).toBe('LegalEntityNotFound');
  });

  it('refuses a code already used in the legal entity, ignoring case and counting inactive premises', async () => {
    const first = await premisesOk({ code: premisesCode('POSL1') });

    for (const value of ['POSL1', 'posl1']) {
      const r = await as(ACTOR_A, () =>
        createBusinessPremises(userDb, {
          legalEntityId: ledger.legalEntityId,
          code: premisesCode(value),
          name: 'Drugi',
          address: ADDRESS,
        }),
      );
      expect(isErr(r) && r.error).toEqual({
        kind: 'BusinessPremisesCodeAlreadyExists',
        legalEntityId: ledger.legalEntityId,
        code: value,
      });
    }

    const d = await as(ACTOR_A, () => deactivateBusinessPremises(userDb, first.id));
    expect(isOk(d)).toBe(true);
    const afterDeactivation = await as(ACTOR_A, () =>
      createBusinessPremises(userDb, {
        legalEntityId: ledger.legalEntityId,
        code: premisesCode('POSL1'),
        name: 'Drugi',
        address: ADDRESS,
      }),
    );
    expect(isErr(afterDeactivation) && afterDeactivation.error.kind).toBe(
      'BusinessPremisesCodeAlreadyExists',
    );
  });

  it('allows the same code in another legal entity', async () => {
    await premisesOk({ code: premisesCode('POSL1') });
    const other = await setupLedger(userDb, ACTOR_A, OIB_TWO, 'Second Co');
    const elsewhere = await premisesOk({
      legalEntityId: other.legalEntityId,
      code: premisesCode('POSL1'),
    });
    expect(elsewhere.legalEntityId).toBe(other.legalEntityId);
  });
});

describe('updateBusinessPremises and its lifecycle', () => {
  it('changes the name and replaces the address as a whole', async () => {
    const premises = await premisesOk();
    const newAddress = { street: 'Vlaška 5', postalCode: '10000', city: 'Zagreb', country: 'HR' };

    const r = await as(ACTOR_A, () =>
      updateBusinessPremises(userDb, premises.id, { name: 'Centar', address: newAddress }),
    );
    expect(isOk(r) && r.value).toMatchObject({
      name: 'Centar',
      address: newAddress,
      code: 'POSL1',
    });

    const noop = await as(ACTOR_A, () => updateBusinessPremises(userDb, premises.id, {}));
    expect(isOk(noop) && isOk(r) && noop.value).toEqual(isOk(r) ? r.value : null);
  });

  it('refuses a premises that does not exist or is inactive', async () => {
    const missing = unsafeBusinessPremisesId(MISSING_UUID);
    const notFound = await as(ACTOR_A, () =>
      updateBusinessPremises(userDb, missing, { name: 'x' }),
    );
    expect(isErr(notFound) && notFound.error).toEqual({
      kind: 'BusinessPremisesNotFound',
      id: missing,
    });

    const premises = await premisesOk();
    await as(ACTOR_A, () => deactivateBusinessPremises(userDb, premises.id));
    const inactive = await as(ACTOR_A, () =>
      updateBusinessPremises(userDb, premises.id, { name: 'x' }),
    );
    expect(isErr(inactive) && inactive.error).toEqual({
      kind: 'CannotUpdateInactiveBusinessPremises',
      id: premises.id,
    });
  });

  it('deactivates and reactivates idempotently, recording the reasons', async () => {
    const premises = await premisesOk();

    const off = await as(ACTOR_A, () =>
      deactivateBusinessPremises(userDb, premises.id, 'closed for winter'),
    );
    if (!isOk(off)) throw new Error('deactivate failed');
    expect(off.value.isActive).toBe(false);
    expect(off.value.deactivatedAt).toBeInstanceOf(Date);

    const again = await as(ACTOR_A, () => deactivateBusinessPremises(userDb, premises.id));
    expect(isOk(again) && again.value).toEqual(off.value);

    const on = await as(ACTOR_A, () => reactivateBusinessPremises(userDb, premises.id, 'spring'));
    if (!isOk(on)) throw new Error('reactivate failed');
    expect(on.value).toMatchObject({ isActive: true, deactivatedAt: null });
    expect(on.value.metadata.lifecycle_history).toMatchObject([
      { event: 'deactivate', reason: 'closed for winter' },
      { event: 'reactivate', reason: 'spring' },
    ]);

    const missing = unsafeBusinessPremisesId(MISSING_UUID);
    const notFound = await as(ACTOR_A, () => reactivateBusinessPremises(userDb, missing));
    expect(isErr(notFound) && notFound.error.kind).toBe('BusinessPremisesNotFound');
  });

  it('leaves the registers of a deactivated premises as they are', async () => {
    const premises = await premisesOk();
    const register = await registerOk(premises.id);
    await as(ACTOR_A, () => deactivateBusinessPremises(userDb, premises.id));
    expect((await findRegister(register.id))?.isActive).toBe(true);
  });
});

describe('listBusinessPremises', () => {
  const list = (
    filters: Parameters<typeof listBusinessPremises>[1],
    cursor: Parameters<typeof listBusinessPremises>[2] = null,
    limit = 50,
  ) =>
    as(ACTOR_A, () =>
      withTenantTx(userDb, (tx) => listBusinessPremises(tx, filters, cursor, limit)),
    );

  it('lists by name, filters by legal entity, hides inactive ones and pages', async () => {
    const other = await setupLedger(userDb, ACTOR_A, OIB_TWO, 'Second Co');
    const b = await premisesOk({ code: premisesCode('P2'), name: 'Bar' });
    const a = await premisesOk({ code: premisesCode('P1'), name: 'Aperitiv' });
    const closed = await premisesOk({ code: premisesCode('P3'), name: 'Zatvoreno' });
    await premisesOk({
      legalEntityId: other.legalEntityId,
      code: premisesCode('P1'),
      name: 'Drugdje',
    });
    await as(ACTOR_A, () => deactivateBusinessPremises(userDb, closed.id));

    const mine = await list({ legalEntityId: ledger.legalEntityId });
    expect(mine.businessPremises.map((p) => p.id)).toEqual([a.id, b.id]);

    const withInactive = await list({ legalEntityId: ledger.legalEntityId, includeInactive: true });
    expect(withInactive.businessPremises.map((p) => p.name)).toEqual([
      'Aperitiv',
      'Bar',
      'Zatvoreno',
    ]);

    expect((await list({})).businessPremises).toHaveLength(3);

    const pageOne = await list({ legalEntityId: ledger.legalEntityId }, null, 1);
    expect(pageOne.businessPremises.map((p) => p.id)).toEqual([a.id]);
    const pageTwo = await list({ legalEntityId: ledger.legalEntityId }, pageOne.nextCursor, 1);
    expect(pageTwo.businessPremises.map((p) => p.id)).toEqual([b.id]);
    expect(pageTwo.nextCursor).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Cash registers
// ---------------------------------------------------------------------------

describe('createCashRegister', () => {
  it('creates a register in a premises and takes the legal entity from it', async () => {
    const premises = await premisesOk();
    const r = await as(ACTOR_A, () =>
      createCashRegister(userDb, {
        businessPremisesId: premises.id,
        code: registerCode('1'),
        name: 'Šank',
        currency: 'EUR',
        linkedAccountId: ledger.cash,
        metadata: { drawer: 'left' },
      }),
    );
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;

    expect(r.value).toMatchObject({
      tenantId: FINANCIAL_TENANT_A,
      legalEntityId: ledger.legalEntityId,
      businessPremisesId: premises.id,
      code: '1',
      name: 'Šank',
      currency: 'EUR',
      linkedAccountId: ledger.cash,
      isActive: true,
      metadata: { drawer: 'left' },
    });
    expect(await findRegister(r.value.id)).toEqual(r.value);

    const unlinked = await registerOk(premises.id, { code: registerCode('2'), name: 'Terasa' });
    expect(unlinked.linkedAccountId).toBeNull();
  });

  it('refuses a premises that is missing, in another tenant or inactive', async () => {
    const missing = unsafeBusinessPremisesId(MISSING_UUID);
    const input = { code: registerCode('1'), name: 'Šank', currency: 'EUR' as const };

    const notFound = await as(ACTOR_A, () =>
      createCashRegister(userDb, { ...input, businessPremisesId: missing }),
    );
    expect(isErr(notFound) && notFound.error).toEqual({
      kind: 'BusinessPremisesNotFound',
      businessPremisesId: missing,
    });

    const premises = await premisesOk();
    const fromB = await as(ACTOR_B, () =>
      createCashRegister(userDb, { ...input, businessPremisesId: premises.id }),
    );
    expect(isErr(fromB) && fromB.error.kind).toBe('BusinessPremisesNotFound');

    await as(ACTOR_A, () => deactivateBusinessPremises(userDb, premises.id));
    const inactive = await as(ACTOR_A, () =>
      createCashRegister(userDb, { ...input, businessPremisesId: premises.id }),
    );
    expect(isErr(inactive) && inactive.error).toEqual({
      kind: 'BusinessPremisesInactive',
      businessPremisesId: premises.id,
    });
  });

  it('refuses a code already used in the premises, and allows it in another premises', async () => {
    const first = await premisesOk({ code: premisesCode('P1') });
    const second = await premisesOk({ code: premisesCode('P2'), name: 'Drugi' });
    await registerOk(first.id, { code: registerCode('1') });

    const dup = await as(ACTOR_A, () =>
      createCashRegister(userDb, {
        businessPremisesId: first.id,
        code: registerCode('1'),
        name: 'Opet',
        currency: 'EUR',
      }),
    );
    expect(isErr(dup) && dup.error).toEqual({
      kind: 'CashRegisterCodeAlreadyExists',
      businessPremisesId: first.id,
      code: '1',
    });

    const elsewhere = await registerOk(second.id, { code: registerCode('1') });
    expect(elsewhere.businessPremisesId).toBe(second.id);
  });

  it('checks the linked account: it must be in the same legal entity and match a pinned currency', async () => {
    const premises = await premisesOk();
    const other = await setupLedger(userDb, ACTOR_A, OIB_TWO, 'Second Co');
    const base = { businessPremisesId: premises.id, name: 'Šank', currency: 'EUR' as const };

    for (const accountId of [unsafeAccountId(MISSING_UUID), other.cash]) {
      const r = await as(ACTOR_A, () =>
        createCashRegister(userDb, {
          ...base,
          code: registerCode('1'),
          linkedAccountId: accountId,
        }),
      );
      expect(isErr(r) && r.error).toEqual({ kind: 'LinkedAccountNotFound', accountId });
    }

    const mismatch = await as(ACTOR_A, () =>
      createCashRegister(userDb, {
        ...base,
        code: registerCode('1'),
        linkedAccountId: ledger.usdCash,
      }),
    );
    expect(isErr(mismatch) && mismatch.error).toEqual({
      kind: 'LinkedAccountCurrencyMismatch',
      accountId: ledger.usdCash,
      accountCurrency: 'USD',
      cashRegisterCurrency: 'EUR',
    });

    const usd = await registerOk(premises.id, {
      code: registerCode('2'),
      currency: 'USD',
      linkedAccountId: ledger.usdCash,
    });
    expect(usd.linkedAccountId).toBe(ledger.usdCash);
  });
});

describe('updateCashRegister and its lifecycle', () => {
  it('renames, and sets, changes and clears the linked account', async () => {
    const premises = await premisesOk();
    const register = await registerOk(premises.id);
    const update = (fields: Parameters<typeof updateCashRegister>[2]) =>
      as(ACTOR_A, () => updateCashRegister(userDb, register.id, fields));

    const renamed = await update({ name: 'Glavni šank' });
    expect(isOk(renamed) && renamed.value).toMatchObject({
      name: 'Glavni šank',
      linkedAccountId: null,
    });

    const linked = await update({ linkedAccountId: ledger.cash });
    expect(isOk(linked) && linked.value.linkedAccountId).toBe(ledger.cash);

    // Changing a name does not touch the link.
    const stillLinked = await update({ name: 'Šank' });
    expect(isOk(stillLinked) && stillLinked.value.linkedAccountId).toBe(ledger.cash);

    const relinked = await update({ linkedAccountId: ledger.revenue });
    expect(isOk(relinked) && relinked.value.linkedAccountId).toBe(ledger.revenue);

    const cleared = await update({ linkedAccountId: null });
    expect(isOk(cleared) && cleared.value.linkedAccountId).toBeNull();

    const noop = await update({});
    expect(isOk(noop) && isOk(cleared) && noop.value).toEqual(isOk(cleared) ? cleared.value : null);
  });

  it('refuses a linked account from another legal entity or in another currency', async () => {
    const premises = await premisesOk();
    const register = await registerOk(premises.id);
    const other = await setupLedger(userDb, ACTOR_A, OIB_TWO, 'Second Co');

    const foreign = await as(ACTOR_A, () =>
      updateCashRegister(userDb, register.id, { linkedAccountId: other.cash }),
    );
    expect(isErr(foreign) && foreign.error).toEqual({
      kind: 'LinkedAccountNotFound',
      accountId: other.cash,
    });

    const mismatch = await as(ACTOR_A, () =>
      updateCashRegister(userDb, register.id, { linkedAccountId: ledger.usdCash }),
    );
    expect(isErr(mismatch) && mismatch.error.kind).toBe('LinkedAccountCurrencyMismatch');
    expect((await findRegister(register.id))?.linkedAccountId).toBeNull();
  });

  it('refuses a register that does not exist or is inactive', async () => {
    const missing = unsafeCashRegisterId(MISSING_UUID);
    const notFound = await as(ACTOR_A, () => updateCashRegister(userDb, missing, { name: 'x' }));
    expect(isErr(notFound) && notFound.error).toEqual({
      kind: 'CashRegisterNotFound',
      id: missing,
    });

    const premises = await premisesOk();
    const register = await registerOk(premises.id);
    await as(ACTOR_A, () => deactivateCashRegister(userDb, register.id));
    const inactive = await as(ACTOR_A, () =>
      updateCashRegister(userDb, register.id, { name: 'x' }),
    );
    expect(isErr(inactive) && inactive.error).toEqual({
      kind: 'CannotUpdateInactiveCashRegister',
      id: register.id,
    });
  });

  it('deactivates and reactivates idempotently, recording the reasons', async () => {
    const premises = await premisesOk();
    const register = await registerOk(premises.id);

    const off = await as(ACTOR_A, () => deactivateCashRegister(userDb, register.id, 'broken'));
    if (!isOk(off)) throw new Error('deactivate failed');
    expect(off.value.isActive).toBe(false);

    const again = await as(ACTOR_A, () => deactivateCashRegister(userDb, register.id));
    expect(isOk(again) && again.value).toEqual(off.value);

    const on = await as(ACTOR_A, () => reactivateCashRegister(userDb, register.id, 'repaired'));
    if (!isOk(on)) throw new Error('reactivate failed');
    expect(on.value).toMatchObject({ isActive: true, deactivatedAt: null, code: '1' });
    expect(on.value.metadata.lifecycle_history).toMatchObject([
      { event: 'deactivate', reason: 'broken' },
      { event: 'reactivate', reason: 'repaired' },
    ]);

    const missing = unsafeCashRegisterId(MISSING_UUID);
    const notFound = await as(ACTOR_A, () => deactivateCashRegister(userDb, missing));
    expect(isErr(notFound) && notFound.error.kind).toBe('CashRegisterNotFound');
  });
});

describe('listCashRegisters', () => {
  const list = (
    filters: Parameters<typeof listCashRegisters>[1],
    cursor: Parameters<typeof listCashRegisters>[2] = null,
    limit = 50,
  ) =>
    as(ACTOR_A, () => withTenantTx(userDb, (tx) => listCashRegisters(tx, filters, cursor, limit)));

  it('lists by name, filters by premises and legal entity, hides inactive ones and pages', async () => {
    const first = await premisesOk({ code: premisesCode('P1') });
    const second = await premisesOk({ code: premisesCode('P2'), name: 'Drugi' });
    const bar = await registerOk(first.id, { code: registerCode('1'), name: 'Šank' });
    const terrace = await registerOk(first.id, { code: registerCode('2'), name: 'Terasa' });
    const old = await registerOk(first.id, { code: registerCode('3'), name: 'Stara' });
    const elsewhere = await registerOk(second.id, { code: registerCode('1'), name: 'Drugdje' });
    await as(ACTOR_A, () => deactivateCashRegister(userDb, old.id));

    const inFirst = await list({ businessPremisesId: first.id });
    expect(inFirst.cashRegisters.map((r) => r.id)).toEqual([bar.id, terrace.id]);

    const withInactive = await list({ businessPremisesId: first.id, includeInactive: true });
    expect(withInactive.cashRegisters).toHaveLength(3);

    const inSecond = await list({ businessPremisesId: second.id });
    expect(inSecond.cashRegisters.map((r) => r.id)).toEqual([elsewhere.id]);

    expect((await list({ legalEntityId: ledger.legalEntityId })).cashRegisters).toHaveLength(3);

    const pageOne = await list({ businessPremisesId: first.id }, null, 1);
    expect(pageOne.cashRegisters.map((r) => r.id)).toEqual([bar.id]);
    const pageTwo = await list({ businessPremisesId: first.id }, pageOne.nextCursor, 1);
    expect(pageTwo.cashRegisters.map((r) => r.id)).toEqual([terrace.id]);
    expect(pageTwo.nextCursor).toBeNull();
  });
});

describe('premises and registers: tenant isolation', () => {
  it('hides both from another tenant and lets it change nothing', async () => {
    const premises = await premisesOk();
    const register = await registerOk(premises.id);

    expect(await findPremises(premises.id, ACTOR_B)).toBeNull();
    expect(await findRegister(register.id, ACTOR_B)).toBeNull();

    const lists = await as(ACTOR_B, () =>
      withTenantTx(userDb, async (tx) => ({
        premises: await listBusinessPremises(tx, { includeInactive: true }, null, 50),
        registers: await listCashRegisters(tx, { includeInactive: true }, null, 50),
      })),
    );
    expect(lists.premises.businessPremises).toEqual([]);
    expect(lists.registers.cashRegisters).toEqual([]);

    const updates = await as(ACTOR_B, async () => ({
      premises: await updateBusinessPremises(userDb, premises.id, { name: 'x' }),
      register: await updateCashRegister(userDb, register.id, { name: 'x' }),
      premisesOff: await deactivateBusinessPremises(userDb, premises.id),
      registerOff: await deactivateCashRegister(userDb, register.id),
    }));
    expect(Object.values(updates).every(isErr)).toBe(true);

    expect(await findPremises(premises.id)).toEqual(premises);
    expect(await findRegister(register.id)).toEqual(register);
  });
});

// ---------------------------------------------------------------------------
// Ledger legs that name a cash register
// ---------------------------------------------------------------------------

describe('a cash register on a ledger leg', () => {
  function cashSale(cashRegisterId: CashRegisterId): PostTransactionInput {
    return {
      legalEntityId: ledger.legalEntityId,
      effectiveDate: day(2026, 3, 15),
      sourceKind: 'adjustment',
      legs: [
        { accountId: ledger.cash, direction: 'debit', amount: money(500n, 'EUR'), cashRegisterId },
        { accountId: ledger.revenue, direction: 'credit', amount: money(500n, 'EUR') },
      ],
    };
  }

  it('is stored on the leg and copied to the reversal', async () => {
    const premises = await premisesOk();
    const register = await registerOk(premises.id);

    const posted = await postOk(userDb, cashSale(register.id));
    expect(posted.legs.map((l) => l.cashRegisterId)).toEqual([register.id, null]);

    const reversal = await reverse(userDb, { transactionId: posted.transaction.id });
    expect(isOk(reversal) && reversal.value.legs.map((l) => l.cashRegisterId)).toEqual([
      register.id,
      null,
    ]);
  });

  it('is accepted when the register has been deactivated', async () => {
    const premises = await premisesOk();
    const register = await registerOk(premises.id);
    await as(ACTOR_A, () => deactivateCashRegister(userDb, register.id));

    const posted = await postOk(userDb, cashSale(register.id));
    expect(posted.legs[0]?.cashRegisterId).toBe(register.id);
  });

  it('is refused when the register is missing or belongs to another legal entity', async () => {
    const other = await setupLedger(userDb, ACTOR_A, OIB_TWO, 'Second Co');
    const otherPremises = await premisesOk({ legalEntityId: other.legalEntityId });
    const foreign = await registerOk(otherPremises.id);

    for (const cashRegisterId of [unsafeCashRegisterId(MISSING_UUID), foreign.id]) {
      const r = await post(userDb, cashSale(cashRegisterId));
      expect(isErr(r) && r.error).toEqual({
        kind: 'CashRegisterNotFound',
        lineNumber: 1,
        cashRegisterId,
      });
    }
    expect(await countLedgerRows(serviceDb)).toEqual({ transactions: 0, legs: 0 });
  });
});

// ---------------------------------------------------------------------------
// What the database itself refuses
// ---------------------------------------------------------------------------

describe('migration 0018: what the database itself refuses', () => {
  function expectConstraintViolation(error: unknown, expectedName: string): void {
    if (typeof error !== 'object' || error === null) {
      throw new Error(`expected a Postgres error object, got ${JSON.stringify(error)}`);
    }
    const record = error as Record<string, unknown>;
    if (record.constraint_name === expectedName) return;
    throw new Error(
      `expected constraint ${expectedName}, got ${String(record.constraint_name)}: ${String(record.message)}`,
    );
  }

  async function refused(statement: ReturnType<typeof sql>): Promise<unknown> {
    try {
      await serviceDb.execute(statement);
    } catch (e: unknown) {
      return e;
    }
    throw new Error('expected the statement to be refused, but it succeeded');
  }

  const insertPremises = (c: {
    code?: string;
    name?: string;
    street?: string;
    country?: string;
    isActive?: boolean;
  }) =>
    refused(sql`
      insert into app.business_premises
        (tenant_id, legal_entity_id, code, name, address_street, address_postal_code,
         address_city, address_country, is_active)
      values
        (${FINANCIAL_TENANT_A}, ${ledger.legalEntityId}, ${c.code ?? 'RAW1'}, ${c.name ?? 'Raw'},
         ${c.street ?? 'Ilica 1'}, '10000', 'Zagreb', ${c.country ?? 'HR'}, ${c.isActive ?? true})
    `);

  it('refuses a malformed premises code, name or address', async () => {
    for (const code of ['', 'POSL-1', 'POSL 1', 'ŠANK', 'A'.repeat(21)]) {
      expectConstraintViolation(
        await insertPremises({ code }),
        'business_premises_code_format_check',
      );
    }
    for (const name of ['', ' x', 'x'.repeat(121)]) {
      expectConstraintViolation(await insertPremises({ name }), 'business_premises_name_check');
    }
    expectConstraintViolation(
      await insertPremises({ street: '' }),
      'business_premises_address_check',
    );
    expectConstraintViolation(
      await insertPremises({ street: ' Ilica' }),
      'business_premises_address_check',
    );
    for (const country of ['hr', 'HRV', '']) {
      expectConstraintViolation(
        await insertPremises({ country }),
        'business_premises_address_check',
      );
    }
    expectConstraintViolation(
      await insertPremises({ isActive: false }),
      'business_premises_deactivation_consistency_check',
    );
  });

  it('refuses a malformed register code', async () => {
    const premises = await premisesOk();
    for (const code of ['', '0', '01', '1A', '-1', '1'.repeat(21)]) {
      const e = await refused(sql`
        insert into app.cash_registers
          (tenant_id, legal_entity_id, business_premises_id, code, name, currency)
        values
          (${FINANCIAL_TENANT_A}, ${ledger.legalEntityId}, ${premises.id}, ${code}, 'Raw', 'EUR')
      `);
      expectConstraintViolation(e, 'cash_registers_code_format_check');
    }
  });

  it("refuses a register whose legal entity is not its premises' legal entity", async () => {
    const premises = await premisesOk();
    const other = await setupLedger(userDb, ACTOR_A, OIB_TWO, 'Second Co');
    const e = await refused(sql`
      insert into app.cash_registers
        (tenant_id, legal_entity_id, business_premises_id, code, name, currency)
      values
        (${FINANCIAL_TENANT_A}, ${other.legalEntityId}, ${premises.id}, '1', 'Raw', 'EUR')
    `);
    expectConstraintViolation(e, 'cash_registers_premises_in_legal_entity_fk');
  });

  it('refuses a linked account from another legal entity', async () => {
    const premises = await premisesOk();
    const other = await setupLedger(userDb, ACTOR_A, OIB_TWO, 'Second Co');
    const e = await refused(sql`
      insert into app.cash_registers
        (tenant_id, legal_entity_id, business_premises_id, code, name, currency, linked_account_id)
      values
        (${FINANCIAL_TENANT_A}, ${ledger.legalEntityId}, ${premises.id}, '1', 'Raw', 'EUR', ${other.cash})
    `);
    expectConstraintViolation(e, 'cash_registers_linked_account_in_legal_entity_fk');
  });

  it('refuses a ledger leg that names a register that does not exist or is in another legal entity', async () => {
    const posted = await postOk(userDb, {
      legalEntityId: ledger.legalEntityId,
      effectiveDate: day(2026, 3, 15),
      sourceKind: 'adjustment',
      legs: [
        { accountId: ledger.cash, direction: 'debit', amount: money(100n, 'EUR') },
        { accountId: ledger.revenue, direction: 'credit', amount: money(100n, 'EUR') },
      ],
    });
    const legId = posted.legs[0]?.id;
    if (legId === undefined) throw new Error('no leg');

    const other = await setupLedger(userDb, ACTOR_A, OIB_TWO, 'Second Co');
    const otherPremises = await premisesOk({ legalEntityId: other.legalEntityId });
    const foreign = await registerOk(otherPremises.id);

    for (const registerId of [MISSING_UUID, foreign.id]) {
      const e = await refused(
        sql`update app.transaction_legs set cash_register_id = ${registerId} where id = ${legId}`,
      );
      expectConstraintViolation(e, 'transaction_legs_cash_register_in_legal_entity_fk');
    }
  });

  it('gives the application role no way to delete a premises or a register', async () => {
    const premises = await premisesOk();
    const register = await registerOk(premises.id);
    for (const statement of [
      sql`delete from app.cash_registers where id = ${register.id}`,
      sql`delete from app.business_premises where id = ${premises.id}`,
    ]) {
      await expect(
        as(ACTOR_A, () => withTenantTx(userDb, (tx) => tx.execute(statement))),
      ).rejects.toThrow(/permission denied/);
    }
    expect(await findRegister(register.id)).not.toBeNull();
  });
});
