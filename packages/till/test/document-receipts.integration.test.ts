import { randomUUID } from 'node:crypto';
import { type AccountId, type Money, type ReceiptId, isOk, money } from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import {
  deactivateAccount,
  findTransactionLegsByTransactionId,
  summarizeRevenueAndExpenses,
} from '@bi/financial';
import type {
  CancelDocumentInTxInput,
  IssueDocumentInTxInput,
  IssueDocumentLineInput,
  ReceiptIssuing,
} from '@bi/till-api';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type FiscalizationPort,
  type FiscalizationRequest,
  type TillDeps,
  cancelReceipt,
  closeTillShift,
  computeTillShiftTotals,
  createReceiptIssuing,
  findReceiptById,
  issueReceipt,
  readArticleSales,
  readTradingDay,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import { cleanupTillTestData, ensureTestTenants } from './helpers/test-tenants.js';
import {
  OIB_OTHER_COMPANY,
  type TestClock,
  UNKNOWN_ID,
  type Venue,
  account,
  asA,
  legalEntity,
  taxClass,
  testClock,
  tillDeps,
  venue,
} from './helpers/venue.js';

/**
 * A receipt issued for another module's document: lines the module
 * gives, a pass-through amount, and the document it is for
 * (docs/modules/till.md, "A receipt for another module's document";
 * ADR 0022, section of that name). Against the real database, through
 * `ReceiptIssuing`, the way a module reaches it.
 *
 * The document here is a hotel guest's bill, because that is the first
 * one; the till knows nothing of hotels.
 */

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;
let clock: TestClock;
let deps: TillDeps;
let v: Venue;
let touristTax: AccountId;
let seen: FiscalizationRequest[];
let issuing: ReceiptIssuing;

beforeAll(async () => {
  ({ userDb, serviceDb, superuserDb } = getTestDbClients());
  await ensureTestTenants(serviceDb);
});

afterAll(async () => {
  await cleanupTillTestData(superuserDb);
});

beforeEach(async () => {
  await cleanupTillTestData(superuserDb);
  // 11:00 in Zagreb on Tuesday 8 December 2026.
  clock = testClock('2026-12-08T10:00:00.000Z');
  v = await venue(userDb, clock);
  touristTax = await account(userDb, asA, v.company, '2480', 'liability');
  seen = [];
  const base = tillDeps(clock);
  const recording: FiscalizationPort = {
    mode: 'simulated',
    async fiscalize(request) {
      seen.push(request);
      return base.fiscalization.fiscalize(request);
    },
  };
  deps = { ...base, fiscalization: recording };
  issuing = createReceiptIssuing(deps);
});

const eur = (cents: bigint): Money => money(cents, 'EUR');
const inA = <T>(fn: (tx: TenantTx) => Promise<T>) => asA(() => withTenantTx(userDb, fn));
const raw0 = (statement: ReturnType<typeof sql>) => inA((tx) => tx.execute(statement));
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/** Two nights at 118.00 with 13 % VAT in them. */
const nights = (quantity = 2): IssueDocumentLineInput => ({
  kind: 'sale',
  description: 'Noćenje, Standard Double',
  groupName: 'Smještaj',
  quantity,
  unitPrice: eur(11800n),
  taxClassId: v.foodTax,
});
/** Two adults for two nights at 1.33 a person a night. */
const tax = (quantity = 4, accountId: AccountId = touristTax): IssueDocumentLineInput => ({
  kind: 'pass_through',
  description: 'Turistička pristojba',
  quantity,
  unitAmount: eur(133n),
  accountId,
});
/** A minibar at 10.00 with 25 % VAT and 3 % consumption tax in it. */
const minibar = (): IssueDocumentLineInput => ({
  kind: 'sale',
  description: 'Minibar',
  quantity: 1,
  unitPrice: eur(1000n),
  taxClassId: v.drinksTax,
});

const bill = (
  lines: readonly IssueDocumentLineInput[],
  overrides: Partial<IssueDocumentInTxInput> = {},
): IssueDocumentInTxInput => ({
  businessUnitId: v.cafe,
  staffSessionToken: v.token,
  tillRegisterId: v.register.id,
  paymentMethod: 'card',
  clientRequestId: randomUUID(),
  sourceModule: 'accommodation',
  sourceId: randomUUID(),
  lines,
  ...overrides,
});
const issue = (input: IssueDocumentInTxInput) => inA((tx) => issuing.issueDocumentInTx(tx, input));
const refusal = async (input: IssueDocumentInTxInput) => {
  const result = await issue(input);
  return isOk(result) ? 'ok' : result.error;
};
async function issued(input: IssueDocumentInTxInput) {
  const result = await issue(input);
  if (!isOk(result)) throw new Error(`not issued: ${JSON.stringify(result.error)}`);
  return result.value;
}
const receiptOf = async (id: ReceiptId) => {
  const found = await inA((tx) => findReceiptById(tx, v.cafe, id));
  if (found === null) throw new Error(`receipt ${id} is not there`);
  return found;
};
const legsOf = async (id: ReceiptId) => {
  const { receipt } = await receiptOf(id);
  const legs = await inA((tx) => findTransactionLegsByTransactionId(tx, receipt.transactionId));
  return legs.map((l) => [l.direction, l.accountId, l.amount, l.cashRegisterId]);
};

describe('a receipt for another module’s document', () => {
  it('is a receipt like any other, with the module’s lines and a part that is no revenue', async () => {
    const sourceId = randomUUID();
    const done = await issued(bill([nights(), tax(), minibar()], { sourceId }));

    expect(done).toMatchObject({
      repeated: false,
      number: '1/POSL1/1',
      issuedAt: clock.now,
      total: eur(23600n + 532n + 1000n),
      paymentMethod: 'card',
    });

    const { receipt, lines, taxes } = await receiptOf(done.receiptId);
    expect(receipt).toMatchObject({
      kind: 'sale',
      number: 1,
      total: eur(25132n),
      // 236.00 at 13 %: 27.15 VAT. 10.00 at 25 % and 3 %: 1.95 and 0.23.
      totalNet: eur(23600n - 2715n + 1000n - 195n - 23n),
      totalVat: eur(2715n + 195n),
      totalConsumptionTax: eur(23n),
      totalPassThrough: eur(532n),
      sourceModule: 'accommodation',
      sourceId,
      operatorName: 'Ana',
      shiftId: v.shift?.id,
      fiscalStatus: 'pending',
    });
    expect(
      lines.map((l) => [
        l.lineNumber,
        l.articleId,
        l.articleName,
        l.articleGroupName,
        l.quantity,
        l.unitPrice.amount,
        l.lineTotal.amount,
        l.taxClassId,
        l.vatRateBp,
        l.passThroughAccountId,
      ]),
    ).toEqual([
      [1, null, 'Noćenje, Standard Double', 'Smještaj', 2, 11800n, 23600n, v.foodTax, 1300, null],
      // In the order the module gave them: the tax stands under the nights it belongs to.
      [2, null, 'Turistička pristojba', null, 4, 133n, 532n, null, 0, touristTax],
      [3, null, 'Minibar', null, 1, 1000n, 1000n, v.drinksTax, 2500, null],
    ]);
    // The pass-through amount is in no tax line.
    expect(taxes.map((t) => [t.vatRateBp, t.consumptionTaxRateBp, t.gross.amount])).toEqual([
      [1300, 0, 23600n],
      [2500, 300, 1000n],
    ]);
  });

  it('credits the pass-through amount to its own account, and only the net to revenue', async () => {
    const done = await issued(bill([nights(), tax(), minibar()]));
    expect(await legsOf(done.receiptId)).toEqual([
      ['debit', v.accounts.cardReceivables, 25132n, null],
      ['credit', v.accounts.revenue, 21667n, null],
      ['credit', v.accounts.vat, 2910n, null],
      ['credit', v.accounts.consumptionTax, 23n, null],
      // Owed on to the tourist board: a liability, not the venue's money.
      ['credit', touristTax, 532n, null],
    ]);

    const rows = await inA((tx) =>
      summarizeRevenueAndExpenses(tx, {
        from: day('2026-12-01'),
        to: day('2026-12-31'),
        granularity: 'day',
        tagKey: 'org.unit_id',
      }),
    );
    expect(rows).toEqual([
      {
        legalEntityId: v.company,
        tagValue: v.cafe,
        period: '2026-12-08',
        revenue: eur(21667n),
        expenses: eur(0n),
      },
    ]);
  });

  it('can be all pass-through: paid in cash into the drawer, with no tax line at all', async () => {
    const done = await issued(bill([tax(2)], { paymentMethod: 'cash' }));
    const { receipt, taxes } = await receiptOf(done.receiptId);
    expect(receipt).toMatchObject({
      total: eur(266n),
      totalNet: eur(0n),
      totalVat: eur(0n),
      totalPassThrough: eur(266n),
    });
    expect(taxes).toEqual([]);
    expect(await legsOf(done.receiptId)).toEqual([
      ['debit', v.accounts.cash, 266n, v.cashRegisterId],
      ['credit', touristTax, 266n, null],
    ]);
    // The drawer is expected to hold it.
    if (!v.shift) throw new Error('no shift');
    const shift = v.shift;
    const totals = await inA((tx) => computeTillShiftTotals(tx, shift));
    expect(totals.expectedCash).toEqual(eur(5000n + 266n));
  });

  it('is fiscalized after the commit, with the pass-through amount as its own figure', async () => {
    const done = await issued(bill([nights(), tax()]));
    expect(seen).toEqual([]);

    const after = await asA(() => issuing.fiscalizeAfterCommit(userDb, v.cafe, done.receiptId));
    expect(after.fault).toBeNull();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      receiptId: done.receiptId,
      total: eur(24132n),
      passThrough: eur(532n),
      paymentMethod: 'card',
    });
    expect(seen[0]?.taxes.map((t) => t.gross.amount)).toEqual([23600n]);
    expect((await receiptOf(done.receiptId)).receipt.fiscalStatus).toBe('fiscalized');
  });

  it('takes the next number of the register, between two sales over the counter', async () => {
    const sale = (requestId = randomUUID()) =>
      asA(() =>
        issueReceipt(userDb, deps, {
          businessUnitId: v.cafe,
          staffSessionToken: v.token,
          tillRegisterId: v.register.id,
          paymentMethod: 'cash',
          clientRequestId: requestId,
          lines: [{ articleId: v.espresso, quantity: 1 }],
        }),
      );
    const first = await sale();
    const document = await issued(bill([nights()]));
    const last = await sale();
    expect([
      isOk(first) && first.value.receipt.number,
      document.number,
      isOk(last) && last.value.receipt.number,
    ]).toEqual([1, '2/POSL1/1', 3]);
    // A sale over the counter is as it was: no document, nothing passed through.
    expect(isOk(first) && first.value.receipt).toMatchObject({
      sourceModule: null,
      sourceId: null,
      totalPassThrough: eur(0n),
    });
  });
});

describe('what a document’s receipt is refused for', () => {
  it('issues nothing and uses no number', async () => {
    const elsewhere = await legalEntity(userDb, asA, 'Drugi d.o.o.', OIB_OTHER_COMPANY);
    const theirTax = await taxClass(userDb, asA, elsewhere, 'Smještaj', 1300);
    const theirAccount = await account(userDb, asA, elsewhere, '2480', 'liability');
    const closed = await account(userDb, asA, v.company, '2481', 'liability');
    const done = await asA(() => deactivateAccount(userDb, closed));
    if (!isOk(done)) throw new Error('fixture: the account was not deactivated');
    const heading = await account(userDb, asA, v.company, '2490', 'liability', {
      isPostable: false,
    });

    expect(await refusal(bill([]))).toEqual({ kind: 'NoLines' });
    expect(await refusal(bill([{ ...nights(), taxClassId: theirTax }]))).toEqual({
      kind: 'TaxClassNotFound',
      lineNumber: 1,
      taxClassId: theirTax,
    });
    expect(await refusal(bill([nights(), { ...nights(), unitPrice: money(100n, 'USD') }]))).toEqual(
      {
        kind: 'LineCurrencyMismatch',
        lineNumber: 2,
        lineCurrency: 'USD',
        registerCurrency: 'EUR',
      },
    );
    // A pass-through amount lands in a liability of the venue's own company, or nowhere.
    const reasonFor = async (accountId: AccountId) => {
      const error = await refusal(bill([nights(), tax(4, accountId)]));
      return error === 'ok'
        ? 'ok'
        : 'reason' in error
          ? [error.kind, error.lineNumber, error.reason]
          : error.kind;
    };
    expect(await reasonFor(v.accounts.revenue)).toEqual([
      'PassThroughAccountNotUsable',
      2,
      'not_a_liability',
    ]);
    expect(await reasonFor(theirAccount)).toEqual(['PassThroughAccountNotUsable', 2, 'not_found']);
    expect(await reasonFor(UNKNOWN_ID as AccountId)).toEqual([
      'PassThroughAccountNotUsable',
      2,
      'not_found',
    ]);
    expect(await reasonFor(closed)).toEqual(['PassThroughAccountNotUsable', 2, 'inactive']);
    expect(await reasonFor(heading)).toEqual(['PassThroughAccountNotUsable', 2, 'not_postable']);
    expect(await refusal(bill([{ ...nights(), unitPrice: eur(0n) }]))).toEqual({
      kind: 'ZeroTotal',
    });
    expect(await refusal(bill([nights()], { staffSessionToken: 'not-a-session' }))).toEqual({
      kind: 'StaffSessionNotValid',
    });

    // After all of that the register's first number is still to be taken.
    expect((await issued(bill([nights()]))).number).toBe('1/POSL1/1');
  });

  it('needs an open shift, like every receipt', async () => {
    await cleanupTillTestData(superuserDb);
    v = await venue(userDb, clock, { shift: 'none' });
    touristTax = await account(userDb, asA, v.company, '2480', 'liability');
    expect(await refusal(bill([nights(), tax()]))).toEqual({
      kind: 'NoOpenShift',
      tillRegisterId: v.register.id,
    });
  });

  it('gives a document one receipt, and a repeated request the receipt it got', async () => {
    const input = bill([nights(), tax()]);
    const first = await issued(input);

    const again = await issued(input);
    expect([again.receiptId, again.repeated]).toEqual([first.receiptId, true]);

    // The same document asked for again as a new request: refused, with the receipt it has.
    expect(await refusal({ ...input, clientRequestId: randomUUID() })).toEqual({
      kind: 'DocumentAlreadyIssued',
      receiptId: first.receiptId,
    });
    expect((await issued(bill([nights()]))).number).toBe('2/POSL1/1');
  });

  it('throws on what only a bug in the calling module can send', async () => {
    const broken = (
      line: IssueDocumentLineInput,
      overrides: Partial<IssueDocumentInTxInput> = {},
    ) => issue(bill([line], overrides));
    await expect(broken({ ...nights(), quantity: 0 })).rejects.toThrow(/line 1 is malformed/);
    await expect(broken({ ...nights(), quantity: 1.5 })).rejects.toThrow(/malformed/);
    await expect(broken({ ...nights(), description: '' })).rejects.toThrow(/malformed/);
    await expect(broken({ ...nights(), unitPrice: eur(-1n) })).rejects.toThrow(/malformed/);
    await expect(broken(nights(), { sourceModule: 'Hotel' })).rejects.toThrow(/module key/);
    await expect(broken(nights(), { sourceId: 'a-bill' })).rejects.toThrow(/UUID/);
  });
});

describe('what the till does with such a receipt afterwards', () => {
  it('does not cancel it at the till: only its module may ask', async () => {
    const done = await issued(bill([nights(), tax()]));
    const cancelled = await asA(() =>
      cancelReceipt(userDb, deps, {
        businessUnitId: v.cafe,
        staffSessionToken: v.token,
        receiptId: done.receiptId,
        reason: 'Pogrešan gost',
        clientRequestId: randomUUID(),
      }),
    );
    expect(cancelled).toEqual({
      kind: 'err',
      error: { kind: 'ReceiptOwnedByModule', receiptId: done.receiptId, module: 'accommodation' },
    });
    expect((await receiptOf(done.receiptId)).receipt.cancelledByReceiptId).toBeNull();
  });

  it('cancels it for the module it was issued for: a receipt that takes all of it back', async () => {
    const sourceId = randomUUID();
    const done = await issued(
      bill([nights(), tax(), minibar()], { paymentMethod: 'cash', sourceId }),
    );
    // An hour and a half later, by a colleague's hand or the same: the cancellation has its own moment.
    clock.now = new Date('2026-12-08T11:30:00.000Z');
    const clientRequestId = randomUUID();
    const cancel = (overrides: Partial<CancelDocumentInTxInput> = {}) =>
      inA((tx) =>
        issuing.cancelDocumentInTx(tx, {
          businessUnitId: v.cafe,
          staffSessionToken: v.token,
          sourceModule: 'accommodation',
          receiptId: done.receiptId,
          reason: 'Pogrešan način plaćanja',
          clientRequestId,
          ...overrides,
        }),
      );

    const cancelled = await cancel();
    if (!isOk(cancelled)) throw new Error(`not cancelled: ${JSON.stringify(cancelled.error)}`);
    expect(cancelled.value).toMatchObject({
      repeated: false,
      number: '2/POSL1/1',
      issuedAt: clock.now,
      total: eur(-25132n),
    });

    const { receipt, lines, taxes, cancels } = await receiptOf(cancelled.value.receiptId);
    expect(receipt).toMatchObject({
      kind: 'cancellation',
      cancelsReceiptId: done.receiptId,
      cancellationReason: 'Pogrešan način plaćanja',
      paymentMethod: 'cash',
      total: eur(-25132n),
      totalNet: eur(-21667n),
      totalVat: eur(-2910n),
      totalConsumptionTax: eur(-23n),
      totalPassThrough: eur(-532n),
      // It names the receipt it cancels, not the document.
      sourceModule: null,
      sourceId: null,
    });
    expect(cancels?.id).toBe(done.receiptId);
    expect(
      lines.map((l) => [l.articleName, l.quantity, l.lineTotal.amount, l.passThroughAccountId]),
    ).toEqual([
      ['Noćenje, Standard Double', -2, -23600n, null],
      ['Turistička pristojba', -4, -532n, touristTax],
      ['Minibar', -1, -1000n, null],
    ]);
    expect(taxes.map((t) => t.gross.amount)).toEqual([-23600n, -1000n]);
    expect((await receiptOf(done.receiptId)).receipt.cancelledByReceiptId).toBe(
      cancelled.value.receiptId,
    );

    // The ledger gives every part back, the tourist tax to the account it was owed to.
    expect(await legsOf(cancelled.value.receiptId)).toEqual([
      ['credit', v.accounts.cash, 25132n, v.cashRegisterId],
      ['debit', v.accounts.revenue, 21667n, null],
      ['debit', v.accounts.vat, 2910n, null],
      ['debit', v.accounts.consumptionTax, 23n, null],
      ['debit', touristTax, 532n, null],
    ]);
    // And the drawer is expected to hold what it held before the guest paid.
    if (!v.shift) throw new Error('no shift');
    const shift = v.shift;
    expect((await inA((tx) => computeTillShiftTotals(tx, shift))).expectedCash).toEqual(eur(5000n));

    // Fiscalized after the commit, the amount passed through said apart and negative.
    const after = await asA(() =>
      issuing.fiscalizeAfterCommit(userDb, v.cafe, cancelled.value.receiptId),
    );
    expect(after.fault).toBeNull();
    expect(seen.at(-1)).toMatchObject({ total: eur(-25132n), passThrough: eur(-532n) });

    // Asked again, it is the same cancellation; asked anew, the receipt is cancelled already.
    const again = await cancel();
    expect(isOk(again) && [again.value.repeated, again.value.receiptId]).toEqual([
      true,
      cancelled.value.receiptId,
    ]);
    expect(await cancel({ clientRequestId: randomUUID() })).toEqual({
      kind: 'err',
      error: {
        kind: 'ReceiptAlreadyCancelled',
        receiptId: done.receiptId,
        cancelledByReceiptId: cancelled.value.receiptId,
      },
    });
    // The document had its receipt: a corrected bill is a new document.
    expect(await refusal(bill([nights()], { sourceId }))).toMatchObject({
      kind: 'DocumentAlreadyIssued',
    });
  });

  it('cancels it for nobody else, and refuses what it refuses at the till', async () => {
    const done = await issued(bill([nights(), tax()]));
    const cancel = (overrides: Partial<CancelDocumentInTxInput> = {}) =>
      inA((tx) =>
        issuing.cancelDocumentInTx(tx, {
          businessUnitId: v.cafe,
          staffSessionToken: v.token,
          sourceModule: 'accommodation',
          receiptId: done.receiptId,
          reason: 'Pogrešan gost',
          clientRequestId: randomUUID(),
          ...overrides,
        }),
      );
    const answer = async (overrides: Partial<CancelDocumentInTxInput>) => {
      const result = await cancel(overrides);
      return isOk(result) ? 'ok' : result.error;
    };

    // Another module's key: the receipt is not its document.
    expect(await answer({ sourceModule: 'table-service' })).toEqual({
      kind: 'ReceiptOwnedByModule',
      receiptId: done.receiptId,
      module: 'accommodation',
    });
    expect(await answer({ reason: '' })).toEqual({ kind: 'InvalidCancellationReason' });
    expect(await answer({ reason: ' padded ' })).toEqual({ kind: 'InvalidCancellationReason' });
    expect(await answer({ staffSessionToken: 'not-a-session' })).toEqual({
      kind: 'StaffSessionNotValid',
    });
    expect(await answer({ receiptId: UNKNOWN_ID as ReceiptId })).toEqual({
      kind: 'ReceiptNotFound',
      receiptId: UNKNOWN_ID,
    });

    // A module that names itself for a sale over the counter has a bug.
    const sale = await asA(() =>
      issueReceipt(userDb, deps, {
        businessUnitId: v.cafe,
        staffSessionToken: v.token,
        tillRegisterId: v.register.id,
        paymentMethod: 'cash',
        clientRequestId: randomUUID(),
        lines: [{ articleId: v.espresso, quantity: 1 }],
      }),
    );
    if (!isOk(sale)) throw new Error('fixture: the sale was not issued');
    await expect(cancel({ receiptId: sale.value.receipt.id })).rejects.toThrow(
      /issued for no document/,
    );
    await expect(cancel({ clientRequestId: 'again' })).rejects.toThrow(/UUID/);
    await expect(cancel({ sourceModule: 'Hotel' })).rejects.toThrow(/module key/);

    // With the drawer counted out there is no shift to cancel in.
    if (!v.shift) throw new Error('no shift');
    const closed = await asA(() =>
      closeTillShift(userDb, deps, {
        businessUnitId: v.cafe,
        staffSessionToken: v.token,
        shiftId: v.shift?.id ?? (UNKNOWN_ID as never),
        countedCash: 5000n + 180n,
      }),
    );
    if (!isOk(closed)) throw new Error(`fixture: the shift was not closed: ${closed.error.kind}`);
    expect(await answer({})).toEqual({ kind: 'NoOpenShift', tillRegisterId: v.register.id });

    // Nothing of all that was written: the receipt stands, and no number was used.
    expect((await receiptOf(done.receiptId)).receipt.cancelledByReceiptId).toBeNull();
    const numbers = await raw0(sql`select max(number)::int as last from app.receipts`);
    expect((numbers[0] as { last: number }).last).toBe(2);
  });

  it('counts its net as the day’s sales, and none of its lines as an article or the tax as an item', async () => {
    await issued(bill([nights(), tax(), minibar()]));

    const today = await inA((tx) => readTradingDay(tx, deps, v.cafe));
    expect(today?.currencies).toHaveLength(1);
    expect(today?.currencies[0]?.today).toMatchObject({
      sales: eur(21667n),
      transactions: 1,
      // Two nights and a minibar. The four person-nights of tourist tax are nothing sold.
      items: 3,
    });

    const articles = await inA((tx) =>
      readArticleSales(tx, v.cafe, { from: day('2026-12-01'), to: day('2026-12-31') }),
    );
    expect(articles).toEqual([]);
  });
});

describe('what the database itself keeps of it', () => {
  const raw = (statement: ReturnType<typeof sql>) => inA((tx) => tx.execute(statement));
  const constraintOf = async (attempt: Promise<unknown>): Promise<string> => {
    try {
      await attempt;
      return 'allowed';
    } catch (e: unknown) {
      const r = e as { constraint_name?: unknown; code?: unknown };
      return typeof r.constraint_name === 'string' ? r.constraint_name : String(r.code);
    }
  };
  /** One more line on a receipt, costing nothing, so that only what the line is can be wrong. */
  const extraLine = (
    receiptId: ReceiptId,
    columns: ReturnType<typeof sql>,
    values: ReturnType<typeof sql>,
  ) =>
    raw(sql`
      insert into app.receipt_lines
        (tenant_id, receipt_id, line_number, article_name, quantity, unit_price, line_total,
         vat_rate_bp, consumption_tax_rate_bp, ${columns})
      select tenant_id, id, 99, 'Something', 1, 0, 0, 0, 0, ${values}
      from app.receipts where id = ${receiptId}`);

  it('lets a line be without an article only on a receipt for a document', async () => {
    const sale = await asA(() =>
      issueReceipt(userDb, deps, {
        businessUnitId: v.cafe,
        staffSessionToken: v.token,
        tillRegisterId: v.register.id,
        paymentMethod: 'cash',
        clientRequestId: randomUUID(),
        lines: [{ articleId: v.espresso, quantity: 1 }],
      }),
    );
    if (!isOk(sale)) throw new Error('fixture: no sale');
    const document = await issued(bill([nights()]));
    const taxClassOnly = [sql`tax_class_id`, sql`${v.foodTax}`] as const;

    // On a sale over the counter the commit refuses it.
    expect(await constraintOf(extraLine(sale.value.receipt.id, ...taxClassOnly))).toBe(
      'receipts_consistency_check',
    );
    // On a document's receipt a line need not be an article.
    expect(await constraintOf(extraLine(document.receiptId, ...taxClassOnly))).toBe('allowed');
  });

  it('wants a line to be taxed or passed through, never both and never neither', async () => {
    const document = await issued(bill([nights()]));
    expect(
      await constraintOf(
        extraLine(
          document.receiptId,
          sql`tax_class_id, pass_through_account_id`,
          sql`${v.foodTax}, ${touristTax}`,
        ),
      ),
    ).toBe('receipt_lines_kind_consistency_check');
    expect(
      await constraintOf(extraLine(document.receiptId, sql`article_group_name`, sql`null`)),
    ).toBe('receipt_lines_kind_consistency_check');
  });

  it('keeps the four parts of a total adding up, and one receipt per document', async () => {
    const document = await issued(bill([nights(), tax()]));
    // A pass-through line the receipt's own part does not account for.
    expect(
      await constraintOf(
        raw(sql`
          insert into app.receipt_lines
            (tenant_id, receipt_id, line_number, article_name, quantity, unit_price, line_total,
             vat_rate_bp, consumption_tax_rate_bp, pass_through_account_id)
          select tenant_id, id, 99, 'Something', 1, 100, 100, 0, 0, ${touristTax}
          from app.receipts where id = ${document.receiptId}`),
      ),
    ).toBe('receipts_consistency_check');
    // Nobody changes a receipt's parts or its document afterwards.
    expect(
      await constraintOf(
        raw(sql`update app.receipts set total_pass_through = 0 where id = ${document.receiptId}`),
      ),
    ).toBe('42501');
    expect(
      await constraintOf(
        raw(
          sql`update app.receipts set source_id = gen_random_uuid() where id = ${document.receiptId}`,
        ),
      ),
    ).toBe('42501');
  });
});
