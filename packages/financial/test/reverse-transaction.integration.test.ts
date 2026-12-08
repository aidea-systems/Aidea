import { isErr, isOk, money, unsafeTransactionId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { PostTransactionInput } from '@bi/financial-api';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  closePeriod,
  createPeriod,
  deactivateAccount,
  findTransactionById,
  findTransactionLegsByTransactionId,
  reverseTransaction,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  ACTOR_A,
  ACTOR_B,
  type Ledger,
  as,
  countLedgerRows,
  day,
  postOk,
  reverse,
  setupLedger,
} from './helpers/ledger-fixture.js';
import {
  FINANCIAL_USER_A,
  cleanupFinancialTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

/** A clock long after every period these tests close, so the not-before rule never interferes. */
const LATER = { clock: () => new Date('2030-01-01T00:00:00.000Z') };

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;
let ledger: Ledger;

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

/** A cash sale of 12.50 EUR, tagged the way a module would tag it. */
function sale(overrides: Partial<PostTransactionInput> = {}): PostTransactionInput {
  return {
    legalEntityId: ledger.legalEntityId,
    effectiveDate: day(2026, 3, 15),
    sourceKind: 'adjustment',
    description: 'Cash sale',
    legs: [
      {
        accountId: ledger.cash,
        direction: 'debit',
        amount: money(1250n, 'EUR'),
        partyId: ledger.selfPartyId,
        tags: { 'org.unit_id': 'unit-1' },
        description: 'till drawer',
      },
      {
        accountId: ledger.revenue,
        direction: 'credit',
        amount: money(1000n, 'EUR'),
        tags: { 'org.unit_id': 'unit-1' },
      },
      { accountId: ledger.vat, direction: 'credit', amount: money(250n, 'EUR') },
    ],
    ...overrides,
  };
}

async function closeMonth(year: number, month: number, lastDay: number): Promise<void> {
  await as(ACTOR_A, async () => {
    const created = await createPeriod(userDb, {
      legalEntityId: ledger.legalEntityId,
      periodKind: 'month',
      startDate: day(year, month, 1),
      endDate: day(year, month, lastDay),
    });
    if (!isOk(created)) throw new Error(`closeMonth: ${JSON.stringify(created.error)}`);
    const closed = await closePeriod(userDb, LATER, created.value.id);
    if (!isOk(closed)) throw new Error(`closeMonth: ${JSON.stringify(closed.error)}`);
  });
}

describe('reverseTransaction: a valid reversal', () => {
  it('posts the mirror image and links the two Transactions', async () => {
    const original = await postOk(userDb, sale());

    const r = await reverse(userDb, {
      transactionId: original.transaction.id,
      reason: 'rung up twice',
    });
    expect(isOk(r)).toBe(true);
    if (!isOk(r)) return;
    const { transaction: reversal, legs } = r.value;

    expect(reversal).toMatchObject({
      legalEntityId: ledger.legalEntityId,
      transactionNumber: 2,
      yearOfEffectiveDate: 2026,
      currency: 'EUR',
      description: 'Reversal of 2026-000001',
      sourceKind: 'reversal',
      status: 'posted',
      reversesTransactionId: original.transaction.id,
      reversedByTransactionId: null,
      metadata: { reversal_reason: 'rung up twice' },
      createdBy: FINANCIAL_USER_A,
    });
    // Dated like the original when no date is given.
    expect(reversal.effectiveDate).toEqual(day(2026, 3, 15));

    // Same legs, same order, direction flipped, everything else copied.
    expect(legs.map((l) => [l.lineNumber, l.accountId, l.direction, l.amount])).toEqual([
      [1, ledger.cash, 'credit', 1250n],
      [2, ledger.revenue, 'debit', 1000n],
      [3, ledger.vat, 'debit', 250n],
    ]);
    expect(legs[0]).toMatchObject({
      partyId: ledger.selfPartyId,
      tags: { 'org.unit_id': 'unit-1' },
      description: 'till drawer',
    });
    expect(legs[2]).toMatchObject({ partyId: null, tags: {}, description: null });

    // The original is marked, and nothing else about it changed.
    const stored = await as(ACTOR_A, () =>
      withTenantTx(userDb, async (tx) => ({
        original: await findTransactionById(tx, original.transaction.id),
        originalLegs: await findTransactionLegsByTransactionId(tx, original.transaction.id),
      })),
    );
    expect(stored.original).toMatchObject({
      status: 'reversed',
      reversedByTransactionId: reversal.id,
      reversesTransactionId: null,
      transactionNumber: 1,
      description: 'Cash sale',
      sourceKind: 'adjustment',
    });
    expect(stored.originalLegs).toEqual(original.legs);
  });

  it('nets every account to zero', async () => {
    const original = await postOk(userDb, sale());
    const r = await reverse(userDb, { transactionId: original.transaction.id });
    if (!isOk(r)) throw new Error('reversal failed');

    const balance = new Map<string, bigint>();
    for (const leg of [...original.legs, ...r.value.legs]) {
      const signed = leg.direction === 'debit' ? leg.amount : -leg.amount;
      balance.set(leg.accountId, (balance.get(leg.accountId) ?? 0n) + signed);
    }
    expect([...balance.values()]).toEqual([0n, 0n, 0n]);
  });

  it('uses the given date and stores no reason when none is given', async () => {
    const original = await postOk(userDb, sale());
    const r = await reverse(userDb, {
      transactionId: original.transaction.id,
      effectiveDate: day(2027, 1, 5),
    });
    expect(isOk(r) && r.value.transaction).toMatchObject({
      yearOfEffectiveDate: 2027,
      transactionNumber: 1,
      metadata: {},
    });
    if (isOk(r)) expect(r.value.transaction.effectiveDate).toEqual(day(2027, 1, 5));
  });

  it('still works after an account of the original was deactivated', async () => {
    const original = await postOk(userDb, sale());
    const d = await as(ACTOR_A, () => deactivateAccount(userDb, ledger.revenue));
    expect(isOk(d)).toBe(true);

    const r = await reverse(userDb, { transactionId: original.transaction.id });
    expect(isOk(r)).toBe(true);
  });
});

describe('reverseTransaction: refusals', () => {
  it('reports a Transaction that does not exist, or is in another tenant, as not found', async () => {
    const missing = unsafeTransactionId('00000000-0000-0000-0000-0000000000aa');
    const r = await reverse(userDb, { transactionId: missing });
    expect(isErr(r) && r.error).toEqual({ kind: 'TransactionNotFound', transactionId: missing });

    const original = await postOk(userDb, sale());
    const fromB = await reverse(userDb, { transactionId: original.transaction.id }, ACTOR_B);
    expect(isErr(fromB) && fromB.error).toEqual({
      kind: 'TransactionNotFound',
      transactionId: original.transaction.id,
    });
    expect(await countLedgerRows(serviceDb)).toEqual({ transactions: 1, legs: 3 });
  });

  it('refuses to reverse a Transaction twice', async () => {
    const original = await postOk(userDb, sale());
    const first = await reverse(userDb, { transactionId: original.transaction.id });
    if (!isOk(first)) throw new Error('first reversal failed');

    const second = await reverse(userDb, { transactionId: original.transaction.id });
    expect(isErr(second) && second.error).toEqual({
      kind: 'TransactionAlreadyReversed',
      transactionId: original.transaction.id,
      reversedByTransactionId: first.value.transaction.id,
    });
    expect((await countLedgerRows(serviceDb)).transactions).toBe(2);
  });

  it('refuses to reverse a reversal', async () => {
    const original = await postOk(userDb, sale());
    const reversal = await reverse(userDb, { transactionId: original.transaction.id });
    if (!isOk(reversal)) throw new Error('reversal failed');

    const r = await reverse(userDb, { transactionId: reversal.value.transaction.id });
    expect(isErr(r) && r.error).toEqual({
      kind: 'CannotReverseAReversal',
      transactionId: reversal.value.transaction.id,
    });
    expect((await countLedgerRows(serviceDb)).transactions).toBe(2);
  });

  it('refuses a date in a closed period, and accepts a date in an open one', async () => {
    const original = await postOk(userDb, sale());
    await closeMonth(2026, 3, 31);

    const sameDay = await reverse(userDb, { transactionId: original.transaction.id });
    expect(isErr(sameDay) && sameDay.error).toMatchObject({
      kind: 'PeriodNotOpen',
      status: 'closed',
      effectiveDate: day(2026, 3, 15),
    });
    // Refused means untouched: the original is still unreversed.
    const untouched = await as(ACTOR_A, () =>
      withTenantTx(userDb, (tx) => findTransactionById(tx, original.transaction.id)),
    );
    expect(untouched).toMatchObject({ status: 'posted', reversedByTransactionId: null });

    const nextMonth = await reverse(userDb, {
      transactionId: original.transaction.id,
      effectiveDate: day(2026, 4, 2),
    });
    expect(isOk(nextMonth)).toBe(true);
  });

  it('throws when the given date is a timestamp instead of a calendar date', async () => {
    const original = await postOk(userDb, sale());
    await expect(
      reverse(userDb, {
        transactionId: original.transaction.id,
        effectiveDate: new Date('2026-03-15T09:00:00.000Z'),
      }),
    ).rejects.toThrow(/calendar date at UTC midnight/);
  });

  it('lets only one of two concurrent reversals through', async () => {
    const original = await postOk(userDb, sale());

    const results = await Promise.all(
      Array.from({ length: 4 }, () => reverse(userDb, { transactionId: original.transaction.id })),
    );
    const succeeded = results.filter(isOk);
    const refused = results.filter(isErr);

    expect(succeeded).toHaveLength(1);
    expect(refused.map((r) => r.error.kind)).toEqual([
      'TransactionAlreadyReversed',
      'TransactionAlreadyReversed',
      'TransactionAlreadyReversed',
    ]);
    expect((await countLedgerRows(serviceDb)).transactions).toBe(2);
  });
});

describe("reverseTransaction: an entry caused by a module's document", () => {
  const RECEIPT = '00000000-0000-0000-0000-0000000d0c01';

  /** The cash sale, posted by a module for one of its documents. */
  function documentSale(): PostTransactionInput {
    const { sourceKind: _manual, ...rest } = sale();
    return { ...rest, sourceKind: 'module_document', sourceModule: 'till', sourceId: RECEIPT };
  }

  it('is refused to anyone but the module that caused it, and nothing is written', async () => {
    const original = await postOk(userDb, documentSale());
    const owned = {
      kind: 'TransactionOwnedByModule',
      transactionId: original.transaction.id,
      sourceModule: 'till',
    };

    // By hand: no module named.
    const byHand = await reverse(userDb, { transactionId: original.transaction.id });
    expect(isErr(byHand) && byHand.error).toEqual(owned);

    // Another module.
    const byAnother = await reverse(userDb, {
      transactionId: original.transaction.id,
      onBehalfOfModule: 'table-service',
    });
    expect(isErr(byAnother) && byAnother.error).toEqual(owned);

    expect(await countLedgerRows(serviceDb)).toEqual({ transactions: 1, legs: 3 });
    const untouched = await as(ACTOR_A, () =>
      withTenantTx(userDb, (tx) => findTransactionById(tx, original.transaction.id)),
    );
    expect(untouched).toMatchObject({ status: 'posted', reversedByTransactionId: null });
  });

  it('leaves the caller’s transaction usable after the refusal', async () => {
    const original = await postOk(userDb, documentSale());
    const other = await postOk(userDb, sale());

    const outcome = await as(ACTOR_A, () =>
      withTenantTx(userDb, async (tx) => {
        const refused = await reverseTransaction(tx, { transactionId: original.transaction.id });
        const fine = await reverseTransaction(tx, { transactionId: other.transaction.id });
        return { refused, fine };
      }),
    );
    expect(isErr(outcome.refused) && outcome.refused.error.kind).toBe('TransactionOwnedByModule');
    expect(isOk(outcome.fine)).toBe(true);
  });

  it('is reversed by the module that caused it, like any other entry', async () => {
    const original = await postOk(userDb, documentSale());
    const r = await reverse(userDb, {
      transactionId: original.transaction.id,
      effectiveDate: day(2026, 3, 16),
      reason: 'receipt cancelled',
      onBehalfOfModule: 'till',
    });
    expect(isOk(r) && r.value.transaction).toMatchObject({
      sourceKind: 'reversal',
      sourceModule: null,
      sourceId: null,
      reversesTransactionId: original.transaction.id,
      effectiveDate: day(2026, 3, 16),
      metadata: { reversal_reason: 'receipt cancelled' },
    });
  });

  it('throws when a module asks to reverse an entry that is not a module’s document', async () => {
    const manual = await postOk(userDb, sale());
    await expect(
      reverse(userDb, { transactionId: manual.transaction.id, onBehalfOfModule: 'till' }),
    ).rejects.toThrow(/not a module's document/);
    expect(await countLedgerRows(serviceDb)).toEqual({ transactions: 1, legs: 3 });
  });
});
