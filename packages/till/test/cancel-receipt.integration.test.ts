import { randomUUID } from 'node:crypto';
import { deactivateArticle } from '@bi/catalog';
import { type ArticleId, type ReceiptId, isErr, isOk, money, unsafeReceiptId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  closePeriod,
  createPeriod,
  deactivateAccount,
  deactivateBusinessPremises,
  deactivateCashRegister,
  deactivateTaxClass,
  findTransactionById,
  findTransactionLegsByTransactionId,
  reverseTransaction,
  summarizeRevenueAndExpenses,
  updateCashRegister,
} from '@bi/financial';
import { businessUnitLookup, updateStaffMember } from '@bi/org';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CancelReceiptInput,
  type FiscalizationPort,
  type FiscalizationRequest,
  type IssueReceiptInput,
  type IssuedReceipt,
  type TillDeps,
  attachTillRegister,
  cancelReceipt,
  deactivateTillRegister,
  findReceiptById,
  formatReceiptNumber,
  issueReceipt,
  listReceipts,
  setTillSettings,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import { TILL_TENANT_A, cleanupTillTestData, ensureTestTenants } from './helpers/test-tenants.js';
import {
  OIB_SECOND_WAITER,
  type TestClock,
  UNKNOWN_ID,
  type Venue,
  account,
  asA,
  asB,
  businessUnit,
  cashRegister,
  logIn,
  openShift,
  staffMember,
  testClock,
  tillDeps,
  venue,
} from './helpers/venue.js';

/**
 * Cancelling a receipt (storno), against the real database with
 * `financial`, `org` and `catalog` wired in as the composition root
 * wires them. The rules under test are docs/modules/till.md,
 * "Cancelling a receipt", and ADR 0022, "Cancelling a receipt".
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
  // 11:00 in Zagreb on Tuesday 8 December 2026.
  clock = testClock('2026-12-08T10:00:00.000Z');
  deps = tillDeps(clock);
  v = await venue(userDb, clock);
});

const inA = <T>(fn: Parameters<typeof withTenantTx<T>>[1]) => asA(() => withTenantTx(userDb, fn));

type Lines = ReadonlyArray<readonly [ArticleId, number]>;

/** Ring up a sale at the fixture cafe and insist that it worked. */
async function sold(
  lines: Lines,
  overrides: Partial<IssueReceiptInput> = {},
  using: TillDeps = deps,
): Promise<IssuedReceipt> {
  const r = await asA(() =>
    issueReceipt(userDb, using, {
      businessUnitId: v.cafe,
      staffSessionToken: v.token,
      tillRegisterId: v.register.id,
      paymentMethod: 'cash',
      clientRequestId: randomUUID(),
      lines: lines.map(([articleId, quantity]) => ({ articleId, quantity })),
      ...overrides,
    }),
  );
  if (!isOk(r)) throw new Error(`expected a receipt, got ${JSON.stringify(r.error)}`);
  return r.value;
}

/** The input of a cancellation at the fixture cafe, with a fresh client request id. */
function cancellation(
  receiptId: ReceiptId,
  overrides: Partial<CancelReceiptInput> = {},
): CancelReceiptInput {
  return {
    businessUnitId: v.cafe,
    staffSessionToken: v.token,
    receiptId,
    reason: 'rung up by mistake',
    clientRequestId: randomUUID(),
    ...overrides,
  };
}

function cancel(
  receiptId: ReceiptId,
  overrides: Partial<CancelReceiptInput> = {},
  using: TillDeps = deps,
) {
  return asA(() => cancelReceipt(userDb, using, cancellation(receiptId, overrides)));
}

/** Cancel and insist that it worked. */
async function cancelled(
  receiptId: ReceiptId,
  overrides: Partial<CancelReceiptInput> = {},
  using: TillDeps = deps,
): Promise<IssuedReceipt> {
  const r = await cancel(receiptId, overrides, using);
  if (!isOk(r)) throw new Error(`expected a cancellation, got ${JSON.stringify(r.error)}`);
  return r.value;
}

/** How many rows tenant A has in a table, counted around RLS. */
async function countOf(table: string): Promise<number> {
  const rows = await superuserDb.execute(
    sql.raw(`select count(*)::int as n from app.${table} where tenant_id = '${TILL_TENANT_A}'`),
  );
  return (rows[0] as { n: number }).n;
}

const eur = (cents: bigint) => money(cents, 'EUR');
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/** Espresso × 2, Sendvič × 1, Pivo × 1: 11.30 with 9.26 net, 1.87 VAT, 0.17 consumption tax. */
const round = (): Promise<IssuedReceipt> =>
  sold([
    [v.espresso, 2],
    [v.sandwich, 1],
    [v.beer, 1],
  ]);

describe('cancelling a receipt', () => {
  it('issues a second receipt that is the exact negative of the first, by whoever cancels', async () => {
    const sale = await round();
    // A colleague cancels it ten minutes later.
    const colleague = await staffMember(userDb, asA, 'Iva', OIB_SECOND_WAITER, [v.cafe]);
    const colleagueToken = await logIn(userDb, asA, clock, v.cafe, colleague);
    clock.now = new Date('2026-12-08T10:10:00.000Z');

    const storno = await cancelled(sale.receipt.id, {
      staffSessionToken: colleagueToken,
      reason: 'three beers rung up, two served',
    });

    expect(storno.repeated).toBe(false);
    expect(storno.receipt).toMatchObject({
      kind: 'cancellation',
      cancelsReceiptId: sale.receipt.id,
      cancellationReason: 'three beers rung up, two served',
      cancelledByReceiptId: null,
      businessUnitId: v.cafe,
      legalEntityId: v.company,
      tillRegisterId: v.register.id,
      cashRegisterId: v.cashRegisterId,
      premisesCode: 'POSL1',
      registerCode: '1',
      // The next number of the same sequence.
      numberYear: 2026,
      number: 2,
      issuedAt: clock.now,
      businessDate: day('2026-12-08'),
      // Who cancelled, not who sold.
      staffMemberId: colleague,
      operatorName: 'Iva',
      operatorOib: OIB_SECOND_WAITER,
      paymentMethod: 'cash',
      total: eur(-1130n),
      totalNet: eur(-926n),
      totalVat: eur(-187n),
      totalConsumptionTax: eur(-17n),
      fiscalStatus: 'fiscalized',
      fiscalMode: 'simulated',
    });
    expect(storno.receipt.transactionId).not.toBe(sale.receipt.transactionId);

    // The same lines, with the quantity and the total turned around.
    expect(storno.lines).toEqual(
      sale.lines.map((line) => ({
        ...line,
        quantity: -line.quantity,
        lineTotal: money(-line.lineTotal.amount, 'EUR'),
      })),
    );
    expect(storno.lines.map((l) => [l.articleName, l.quantity, l.unitPrice, l.lineTotal])).toEqual([
      ['Espresso', -2, eur(180n), eur(-360n)],
      ['Sendvič', -1, eur(420n), eur(-420n)],
      ['Pivo', -1, eur(350n), eur(-350n)],
    ]);
    expect(storno.taxes).toEqual([
      {
        vatRateBp: 1300,
        consumptionTaxRateBp: 0,
        gross: eur(-420n),
        net: eur(-372n),
        vat: eur(-48n),
        consumptionTax: eur(0n),
      },
      {
        vatRateBp: 2500,
        consumptionTaxRateBp: 300,
        gross: eur(-710n),
        net: eur(-554n),
        vat: eur(-139n),
        consumptionTax: eur(-17n),
      },
    ]);

    // Each names the other by its number.
    expect(storno.cancels).toEqual({
      id: sale.receipt.id,
      number: 1,
      premisesCode: 'POSL1',
      registerCode: '1',
      issuedAt: sale.receipt.issuedAt,
    });
    expect(storno.cancelledBy).toBeNull();
    expect(formatReceiptNumber(storno.receipt)).toBe('2/POSL1/1');
  });

  it('leaves the cancelled receipt exactly as it was, and says on reading that it is cancelled', async () => {
    const sale = await round();
    const before = await superuserDb.execute(
      sql`select * from app.receipts where id = ${sale.receipt.id}`,
    );
    const storno = await cancelled(sale.receipt.id);
    const after = await superuserDb.execute(
      sql`select * from app.receipts where id = ${sale.receipt.id}`,
    );
    // Not one column of the row changed.
    expect(after[0]).toEqual(before[0]);

    const read = await inA((tx) => findReceiptById(tx, v.cafe, sale.receipt.id));
    expect(read?.receipt).toEqual({ ...sale.receipt, cancelledByReceiptId: storno.receipt.id });
    expect(read?.lines).toEqual(sale.lines);
    expect(read?.cancels).toBeNull();
    expect(read?.cancelledBy).toMatchObject({ id: storno.receipt.id, number: 2 });
  });

  it('reverses the sale’s ledger entry on the business day of the cancellation', async () => {
    const sale = await round();
    // Cancelled the next morning.
    clock.now = new Date('2026-12-09T08:00:00.000Z');
    const token = await logIn(userDb, asA, clock, v.cafe, v.waiter);
    const storno = await cancelled(sale.receipt.id, {
      staffSessionToken: token,
      reason: 'guest complained',
    });
    expect(storno.receipt.businessDate).toEqual(day('2026-12-09'));

    const reversal = await inA((tx) => findTransactionById(tx, storno.receipt.transactionId));
    expect(reversal).toMatchObject({
      sourceKind: 'reversal',
      reversesTransactionId: sale.receipt.transactionId,
      effectiveDate: day('2026-12-09'),
      metadata: { reversal_reason: 'guest complained' },
    });
    const original = await inA((tx) => findTransactionById(tx, sale.receipt.transactionId));
    expect(original).toMatchObject({
      status: 'reversed',
      reversedByTransactionId: storno.receipt.transactionId,
      effectiveDate: day('2026-12-08'),
    });

    const legs = await inA((tx) =>
      findTransactionLegsByTransactionId(tx, storno.receipt.transactionId),
    );
    expect(legs.map((l) => [l.direction, l.accountId, l.amount, l.cashRegisterId])).toEqual([
      // The cash comes back out of the register it went into.
      ['credit', v.accounts.cash, 1130n, v.cashRegisterId],
      ['debit', v.accounts.revenue, 926n, null],
      ['debit', v.accounts.vat, 187n, null],
      ['debit', v.accounts.consumptionTax, 17n, null],
    ]);

    // The owner's figures: the day of the sale keeps what it had, the
    // day of the cancellation is reduced by it.
    const rows = await inA((tx) =>
      summarizeRevenueAndExpenses(tx, {
        from: day('2026-12-01'),
        to: day('2026-12-31'),
        granularity: 'day',
        tagKey: 'org.unit_id',
      }),
    );
    expect(rows.map((r) => [r.period, r.tagValue, r.revenue])).toEqual([
      ['2026-12-08', v.cafe, eur(926n)],
      ['2026-12-09', v.cafe, eur(-926n)],
    ]);
  });

  it('takes a card payment back out of card receivables', async () => {
    const sale = await sold([[v.sandwich, 2]], { paymentMethod: 'card' });
    const storno = await cancelled(sale.receipt.id);
    expect(storno.receipt).toMatchObject({ paymentMethod: 'card', total: eur(-840n) });

    const legs = await inA((tx) =>
      findTransactionLegsByTransactionId(tx, storno.receipt.transactionId),
    );
    expect(legs.map((l) => [l.direction, l.accountId, l.amount, l.cashRegisterId])).toEqual([
      ['credit', v.accounts.cardReceivables, 840n, null],
      ['debit', v.accounts.revenue, 743n, null],
      ['debit', v.accounts.vat, 97n, null],
    ]);
  });

  it('takes its number from the same sequence, in the year it is itself issued', async () => {
    const first = await sold([[v.espresso, 1]]);
    const storno = await cancelled(first.receipt.id);
    const next = await sold([[v.beer, 1]]);
    expect([first, storno, next].map((r) => formatReceiptNumber(r.receipt))).toEqual([
      '1/POSL1/1',
      '2/POSL1/1',
      '3/POSL1/1',
    ]);

    // Cancelled after New Year: there is no deadline, and the
    // cancellation belongs to the new year's sequence.
    clock.now = new Date('2027-01-02T09:00:00.000Z');
    const token = await logIn(userDb, asA, clock, v.cafe, v.waiter);
    const late = await cancelled(next.receipt.id, { staffSessionToken: token });
    expect(late.receipt).toMatchObject({
      numberYear: 2027,
      number: 1,
      businessDate: day('2027-01-02'),
      cancelsReceiptId: next.receipt.id,
    });
  });

  it('copies from the receipt and the ledger entry, whatever has changed since', async () => {
    const sale = await round();

    // The price list moves on, the article and its tax class are
    // retired, the till's revenue goes to another account, the old one
    // is closed, and the register loses its linked account.
    await superuserDb.execute(
      sql`update app.articles set price_amount = 999, name = 'Espresso XL' where id = ${v.espresso}`,
    );
    const catalogDeps = { businessUnits: businessUnitLookup };
    expect(isOk(await asA(() => deactivateArticle(userDb, catalogDeps, v.cafe, v.beer)))).toBe(
      true,
    );
    expect(isOk(await asA(() => deactivateTaxClass(userDb, v.foodTax)))).toBe(true);
    const newRevenue = await account(userDb, asA, v.company, '7510', 'revenue');
    expect(
      isOk(
        await asA(() =>
          setTillSettings(userDb, deps, {
            businessUnitId: v.cafe,
            revenueAccountId: newRevenue,
            vatAccountId: v.accounts.vat,
            consumptionTaxAccountId: v.accounts.consumptionTax,
            cardReceivablesAccountId: v.accounts.cardReceivables,
          }),
        ),
      ),
    ).toBe(true);
    expect(isOk(await asA(() => deactivateAccount(userDb, v.accounts.revenue)))).toBe(true);
    expect(
      isOk(
        await asA(() => updateCashRegister(userDb, v.cashRegisterId, { linkedAccountId: null })),
      ),
    ).toBe(true);

    const storno = await cancelled(sale.receipt.id);
    expect(storno.receipt.total).toEqual(eur(-1130n));
    expect(storno.lines.map((l) => [l.articleName, l.unitPrice])).toEqual([
      ['Espresso', eur(180n)],
      ['Sendvič', eur(420n)],
      ['Pivo', eur(350n)],
    ]);
    // The revenue comes back out of the account it went into.
    const legs = await inA((tx) =>
      findTransactionLegsByTransactionId(tx, storno.receipt.transactionId),
    );
    expect(legs.map((l) => l.accountId)).toEqual([
      v.accounts.cash,
      v.accounts.revenue,
      v.accounts.vat,
      v.accounts.consumptionTax,
    ]);
  });

  it('cancels a receipt whose fiscalization is still pending', async () => {
    const down: FiscalizationPort = {
      mode: 'simulated',
      async fiscalize() {
        return { kind: 'unavailable', zki: null, message: 'no connection' };
      },
    };
    const sale = await sold([[v.espresso, 1]], {}, { ...deps, fiscalization: down });
    expect(sale.receipt.fiscalStatus).toBe('pending');

    const storno = await cancelled(sale.receipt.id);
    expect(storno.receipt).toMatchObject({ number: 2, fiscalStatus: 'fiscalized' });
  });

  it('sends the cancellation to fiscalization as a receipt with negative amounts', async () => {
    const sale = await round();
    const seen: FiscalizationRequest[] = [];
    const recording: FiscalizationPort = {
      mode: 'simulated',
      async fiscalize(request) {
        seen.push(request);
        return deps.fiscalization.fiscalize(request);
      },
    };
    const storno = await cancelled(sale.receipt.id, {}, { ...deps, fiscalization: recording });

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      receiptId: storno.receipt.id,
      number: 2,
      paymentMethod: 'cash',
      total: eur(-1130n),
      lateDelivery: false,
    });
    expect(seen[0]?.taxes).toEqual(storno.taxes);
    expect(storno.receipt.jir).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('a receipt is cancelled once', () => {
  it('refuses a second cancellation and names the first', async () => {
    const sale = await round();
    const first = await cancelled(sale.receipt.id);

    const second = await cancel(sale.receipt.id);
    expect(isErr(second) && second.error).toEqual({
      kind: 'ReceiptAlreadyCancelled',
      receiptId: sale.receipt.id,
      cancelledByReceiptId: first.receipt.id,
    });
    expect(await countOf('receipts')).toBe(2);
    expect(await countOf('transactions')).toBe(2);
  });

  it('lets one of several cancellations that arrive together through', async () => {
    const sale = await round();
    const results = await Promise.all(Array.from({ length: 4 }, () => cancel(sale.receipt.id)));

    const done = results.filter(isOk);
    const refused = results.filter(isErr);
    expect(done).toHaveLength(1);
    expect(refused.map((r) => r.error.kind)).toEqual([
      'ReceiptAlreadyCancelled',
      'ReceiptAlreadyCancelled',
      'ReceiptAlreadyCancelled',
    ]);
    expect(await countOf('receipts')).toBe(2);
    expect(await countOf('transactions')).toBe(2);
    // The refused ones used no number.
    expect((await sold([[v.espresso, 1]])).receipt.number).toBe(3);
  });

  it('refuses to cancel a cancellation', async () => {
    const sale = await round();
    const storno = await cancelled(sale.receipt.id);
    const r = await cancel(storno.receipt.id);
    expect(isErr(r) && r.error).toEqual({
      kind: 'CannotCancelACancellation',
      receiptId: storno.receipt.id,
    });
  });
});

describe('a repeated cancellation request', () => {
  it('returns the cancellation already issued and issues nothing', async () => {
    const sale = await round();
    const input = cancellation(sale.receipt.id);
    const first = await asA(() => cancelReceipt(userDb, deps, input));
    const retry = await asA(() => cancelReceipt(userDb, deps, { ...input, reason: 'again' }));
    if (!isOk(first) || !isOk(retry)) throw new Error('expected two answers');

    expect([first.value.repeated, retry.value.repeated]).toEqual([false, true]);
    expect(retry.value.receipt).toEqual(first.value.receipt);
    expect(retry.value.receipt.cancellationReason).toBe('rung up by mistake');
    expect(await countOf('receipts')).toBe(2);
  });

  it('yields one cancellation when two copies of a request arrive together', async () => {
    const sale = await round();
    const input = cancellation(sale.receipt.id);
    const [a, b] = await Promise.all([
      asA(() => cancelReceipt(userDb, deps, input)),
      asA(() => cancelReceipt(userDb, deps, input)),
    ]);
    if (!isOk(a) || !isOk(b)) throw new Error('expected two answers');
    expect(a.value.receipt.id).toBe(b.value.receipt.id);
    expect([a.value.repeated, b.value.repeated].sort()).toEqual([false, true]);
    expect(await countOf('receipts')).toBe(2);
  });

  it('is refused when the id was already used for another receipt', async () => {
    const clientRequestId = randomUUID();
    const sale = await sold([[v.espresso, 1]], { clientRequestId });
    const other = await sold([[v.beer, 1]]);

    // The id of the sale itself, reused to cancel it.
    const own = await cancel(sale.receipt.id, { clientRequestId });
    expect(isErr(own) && own.error).toEqual({
      kind: 'ClientRequestIdAlreadyUsed',
      receiptId: sale.receipt.id,
    });

    // The id of one cancellation, reused to cancel another receipt.
    const storno = await cancelled(sale.receipt.id);
    const reused = await cancel(other.receipt.id, {
      clientRequestId: storno.receipt.clientRequestId,
    });
    expect(isErr(reused) && reused.error).toEqual({
      kind: 'ClientRequestIdAlreadyUsed',
      receiptId: storno.receipt.id,
    });
    expect(await countOf('receipts')).toBe(3);
  });
});

describe('what a cancellation is refused for', () => {
  it('a staff session that is not valid, or a staff member without an OIB', async () => {
    const sale = await round();
    const garbage = await cancel(sale.receipt.id, { staffSessionToken: 'not-a-token' });
    expect(isErr(garbage) && garbage.error).toEqual({ kind: 'StaffSessionNotValid' });

    const temp = await staffMember(userDb, asA, 'Novi', null, [v.cafe]);
    const token = await logIn(userDb, asA, clock, v.cafe, temp);
    const noOib = await cancel(sale.receipt.id, { staffSessionToken: token });
    expect(isErr(noOib) && noOib.error).toEqual({
      kind: 'StaffMemberHasNoOib',
      staffMemberId: temp,
    });
  });

  it('a staff member who does not hold cancel-receipts, and nothing is written or numbered', async () => {
    const sale = await round();
    const waiter = await staffMember(
      userDb,
      asA,
      'Iva',
      OIB_SECOND_WAITER,
      [v.cafe],
      ['take-back-cash'],
    );
    const token = await logIn(userDb, asA, clock, v.cafe, waiter);
    const receiptsBefore = await countOf('receipts');

    const refused = await cancel(sale.receipt.id, { staffSessionToken: token });

    expect(isErr(refused) && refused.error).toEqual({
      kind: 'StaffNotPermitted',
      staffMemberId: waiter,
      permission: 'cancel-receipts',
    });
    expect(await countOf('receipts')).toBe(receiptsBefore);
    // Given the permission, the same person cancels at once: it is read with every request.
    await asA(() => updateStaffMember(userDb, waiter, { permissions: ['cancel-receipts'] }));
    const done = await cancelled(sale.receipt.id, { staffSessionToken: token });
    // The next number: the refusal used none.
    expect(done.receipt.number).toBe(sale.receipt.number + 1);
  });

  it('a repeat of a cancellation that was made, which still finds it after the permission is gone', async () => {
    const sale = await round();
    const clientRequestId = randomUUID();
    const first = await cancelled(sale.receipt.id, { clientRequestId });
    const anaId = (
      await inA((tx) =>
        deps.staffSessions.resolveStaffSession(tx, {
          businessUnitId: v.cafe,
          token: v.token,
          now: clock.now,
        }),
      )
    )?.staffMemberId;
    if (anaId === undefined) throw new Error('no holder');
    await asA(() => updateStaffMember(userDb, anaId, { permissions: [] }));

    const again = await cancel(sale.receipt.id, { clientRequestId });

    expect(isOk(again) && [again.value.repeated, again.value.receipt.id]).toEqual([
      true,
      first.receipt.id,
    ]);
  });

  it('a receipt that is unknown, of another unit, or of another tenant', async () => {
    const unknown = unsafeReceiptId(UNKNOWN_ID);
    const missing = await cancel(unknown);
    expect(isErr(missing) && missing.error).toEqual({
      kind: 'ReceiptNotFound',
      receiptId: unknown,
    });

    // A second unit of the same company, with its own waiter.
    const sale = await round();
    const restaurant = await businessUnit(userDb, asA, v.company, 'Restoran');
    const cook = await staffMember(userDb, asA, 'Iva', OIB_SECOND_WAITER, [restaurant]);
    const cookToken = await logIn(userDb, asA, clock, restaurant, cook);
    const viaOtherUnit = await cancel(sale.receipt.id, {
      businessUnitId: restaurant,
      staffSessionToken: cookToken,
    });
    expect(isErr(viaOtherUnit) && viaOtherUnit.error).toEqual({
      kind: 'ReceiptNotFound',
      receiptId: sale.receipt.id,
    });

    const viaOtherTenant = await asB(() =>
      cancelReceipt(userDb, deps, cancellation(sale.receipt.id)),
    );
    expect(isErr(viaOtherTenant) && viaOtherTenant.error).toEqual({ kind: 'StaffSessionNotValid' });
    expect(await countOf('receipts')).toBe(1);
  });

  it('a reason that is missing, untrimmed or too long', async () => {
    const sale = await round();
    for (const reason of ['', '   ', ' mistake', 'mistake\n', 'x'.repeat(501)]) {
      const r = await cancel(sale.receipt.id, { reason });
      expect(isErr(r) && r.error, JSON.stringify(reason.slice(0, 12))).toEqual({
        kind: 'InvalidCancellationReason',
      });
    }
    expect(isOk(await cancel(sale.receipt.id, { reason: 'x'.repeat(500) }))).toBe(true);
  });

  it('a client request id that is not a UUID, which is a bug in the caller', async () => {
    const sale = await round();
    await expect(cancel(sale.receipt.id, { clientRequestId: 'storno-1' })).rejects.toThrow(
      /clientRequestId/,
    );
  });

  it('a register that cannot issue a receipt right now, though it needs no linked account', async () => {
    const sale = await round();
    const reasonOf = async () => {
      const r = await cancel(sale.receipt.id);
      return isErr(r) && r.error.kind === 'TillRegisterNotUsable' ? r.error.reason : r;
    };

    expect(isOk(await asA(() => deactivateBusinessPremises(userDb, v.premisesId)))).toBe(true);
    expect(await reasonOf()).toBe('premises_inactive');

    expect(isOk(await asA(() => deactivateCashRegister(userDb, v.cashRegisterId)))).toBe(true);
    expect(await reasonOf()).toBe('cash_register_inactive');

    expect(isOk(await asA(() => deactivateTillRegister(userDb, deps, v.cafe, v.register.id)))).toBe(
      true,
    );
    expect(await reasonOf()).toBe('till_register_inactive');
    expect(await countOf('receipts')).toBe(1);
  });

  it('a business day in a closed accounting period, while a later day is accepted', async () => {
    // A sale in November, a month that is then closed.
    clock.now = new Date('2026-11-15T10:00:00.000Z');
    let token = await logIn(userDb, asA, clock, v.cafe, v.waiter);
    const sale = await sold([[v.espresso, 1]], { staffSessionToken: token });

    const november = await asA(() =>
      createPeriod(userDb, {
        legalEntityId: v.company,
        periodKind: 'month',
        startDate: day('2026-11-01'),
        endDate: day('2026-11-30'),
      }),
    );
    if (!isOk(november)) throw new Error('fixture');
    const closed = await asA(() =>
      closePeriod(userDb, { clock: () => new Date('2026-12-08T00:00:00.000Z') }, november.value.id),
    );
    expect(isOk(closed)).toBe(true);

    // A cancellation that would itself fall into November is refused...
    clock.now = new Date('2026-11-20T10:00:00.000Z');
    token = await logIn(userDb, asA, clock, v.cafe, v.waiter);
    const refused = await cancel(sale.receipt.id, { staffSessionToken: token });
    expect(isErr(refused) && refused.error).toEqual({
      kind: 'AccountingPeriodClosed',
      businessDate: day('2026-11-20'),
      periodId: november.value.id,
    });
    expect(await countOf('receipts')).toBe(1);

    // ...but the November sale can be cancelled today: the reversal is
    // dated today, and November's books stay as they were closed.
    clock.now = new Date('2026-12-08T10:00:00.000Z');
    token = await logIn(userDb, asA, clock, v.cafe, v.waiter);
    const storno = await cancelled(sale.receipt.id, { staffSessionToken: token });
    // The second receipt of 2026 on this register: the refused attempt used no number.
    expect(storno.receipt).toMatchObject({ businessDate: day('2026-12-08'), number: 2 });
  });
});

describe('a cancellation is all or nothing', () => {
  it('stores nothing and uses no number when the ledger refuses the reversal', async () => {
    const sale = await round();
    const refusing: TillDeps = {
      ...deps,
      ledger: {
        ...deps.ledger,
        async reverseTransaction() {
          return {
            kind: 'err',
            error: { kind: 'TransactionNotFound', transactionId: sale.receipt.transactionId },
          };
        },
      },
    };
    const r = await cancel(sale.receipt.id, {}, refusing);
    expect(isErr(r) && r.error).toMatchObject({
      kind: 'LedgerRefused',
      error: { kind: 'TransactionNotFound' },
    });
    expect(await countOf('receipts')).toBe(1);
    expect(await countOf('transactions')).toBe(1);
    expect((await cancelled(sale.receipt.id)).receipt.number).toBe(2);
  });

  it('takes the reversal back when storing the cancellation fails after it', async () => {
    const sale = await round();
    // A fiscalization whose mode the database does not know: the
    // reversal is posted, then the insert of the receipt row fails.
    const broken = {
      ...deps,
      fiscalization: { ...deps.fiscalization, mode: 'production' },
    } as unknown as TillDeps;

    await expect(cancel(sale.receipt.id, {}, broken)).rejects.toMatchObject({
      constraint_name: 'receipts_fiscal_mode_check',
    });
    expect(await countOf('receipts')).toBe(1);
    expect(await countOf('transactions')).toBe(1);
    const entry = await inA((tx) => findTransactionById(tx, sale.receipt.transactionId));
    expect(entry).toMatchObject({ status: 'posted', reversedByTransactionId: null });

    // Still cancellable, with the number it would have had.
    expect((await cancelled(sale.receipt.id)).receipt.number).toBe(2);
  });

  it('is the only way the sale’s ledger entry is reversed', async () => {
    const sale = await round();
    // By hand, as the manual endpoint does: the ledger refuses.
    const byHand = await inA((tx) =>
      reverseTransaction(tx, { transactionId: sale.receipt.transactionId }),
    );
    expect(isErr(byHand) && byHand.error).toEqual({
      kind: 'TransactionOwnedByModule',
      transactionId: sale.receipt.transactionId,
      sourceModule: 'till',
    });
    expect(await countOf('transactions')).toBe(1);
  });
});

describe('listing cancellations', () => {
  it('lists sales and cancellations together, or one kind, and marks what is cancelled', async () => {
    const first = await sold([[v.espresso, 1]]);
    clock.now = new Date('2026-12-08T10:01:00.000Z');
    const second = await sold([[v.beer, 1]]);
    clock.now = new Date('2026-12-08T10:02:00.000Z');
    const storno = await cancelled(first.receipt.id);

    const list = (filters: Parameters<typeof listReceipts>[2]) =>
      inA((tx) => listReceipts(tx, v.cafe, filters, null, 50));

    const all = await list({});
    expect(all.receipts.map((r) => [r.id, r.kind, r.cancelledByReceiptId])).toEqual([
      [storno.receipt.id, 'cancellation', null],
      [second.receipt.id, 'sale', null],
      [first.receipt.id, 'sale', storno.receipt.id],
    ]);
    expect((await list({ kind: 'cancellation' })).receipts.map((r) => r.id)).toEqual([
      storno.receipt.id,
    ]);
    expect((await list({ kind: 'sale' })).receipts.map((r) => r.id)).toEqual([
      second.receipt.id,
      first.receipt.id,
    ]);
  });
});

describe('till migration 0001: what the database itself refuses', () => {
  /** As the superuser, around grants and RLS: the constraints still stand. */
  const breaks = (statement: string) => superuserDb.execute(sql.raw(statement));

  it('keeps a cancellation’s own row consistent', async () => {
    const sale = await round();
    const storno = await cancelled(sale.receipt.id);
    const one = `where id = '${storno.receipt.id}'`;

    await expect(
      breaks(`update app.receipts set cancellation_reason = null ${one}`),
    ).rejects.toMatchObject({ constraint_name: 'receipts_cancellation_consistency_check' });
    await expect(
      breaks(`update app.receipts set cancels_receipt_id = null ${one}`),
    ).rejects.toMatchObject({ constraint_name: 'receipts_cancellation_consistency_check' });
    await expect(
      breaks(`update app.receipts set cancellation_reason = ' untrimmed ' ${one}`),
    ).rejects.toMatchObject({ constraint_name: 'receipts_cancellation_reason_check' });
    await expect(
      breaks(`update app.receipts set cancels_receipt_id = id ${one}`),
    ).rejects.toMatchObject({ constraint_name: 'receipts_not_own_cancellation_check' });
    // Postgres names the first failing CHECK in the order of their names,
    // so each statement below breaks exactly the rule it is about.
    await expect(
      breaks(
        `update app.receipts set kind = 'refund', cancels_receipt_id = null, cancellation_reason = null ${one}`,
      ),
    ).rejects.toMatchObject({ constraint_name: 'receipts_kind_check' });
    // A cancellation with a positive total, and a sale with a negative one.
    await expect(breaks(`update app.receipts set total = -total ${one}`)).rejects.toMatchObject({
      constraint_name: 'receipts_total_sign_check',
    });
    await expect(
      breaks(`update app.receipts set total = -total where id = '${sale.receipt.id}'`),
    ).rejects.toMatchObject({ constraint_name: 'receipts_total_sign_check' });
    // All four amounts turned around: the parts point the wrong way too.
    const flipped =
      'total = -total, total_net = -total_net, total_vat = -total_vat, total_consumption_tax = -total_consumption_tax';
    await expect(breaks(`update app.receipts set ${flipped} ${one}`)).rejects.toMatchObject({
      constraint_name: 'receipts_parts_sign_check',
    });
    // A sale that claims to cancel something.
    await expect(
      breaks(
        `update app.receipts set cancels_receipt_id = '${storno.receipt.id}' where id = '${sale.receipt.id}'`,
      ),
    ).rejects.toMatchObject({ constraint_name: 'receipts_cancellation_consistency_check' });
  });

  it('lets a receipt be cancelled once, and only from its own register', async () => {
    const secondCash = await cashRegister(userDb, asA, v.premisesId, '2', v.accounts.cash);
    const second = await asA(() =>
      attachTillRegister(userDb, deps, { businessUnitId: v.cafe, cashRegisterId: secondCash }),
    );
    if (!isOk(second)) throw new Error('fixture');
    await openShift(userDb, asA, clock, v.cafe, second.value.id, v.token);

    const a = await sold([[v.espresso, 1]]);
    const b = await sold([[v.beer, 1]]);
    const elsewhere = await sold([[v.espresso, 1]], { tillRegisterId: second.value.id });
    const stornoA = await cancelled(a.receipt.id);
    const stornoB = await cancelled(b.receipt.id);

    // A second cancellation of the same receipt.
    await expect(
      breaks(
        `update app.receipts set cancels_receipt_id = '${a.receipt.id}' where id = '${stornoB.receipt.id}'`,
      ),
    ).rejects.toMatchObject({ constraint_name: 'receipts_cancels_receipt_unique' });
    // A cancellation pointed at a receipt of another register.
    await expect(
      breaks(
        `update app.receipts set cancels_receipt_id = '${elsewhere.receipt.id}' where id = '${stornoA.receipt.id}'`,
      ),
    ).rejects.toMatchObject({ constraint_name: 'receipts_cancels_receipt_fk' });
  });

  it('refuses, at commit, a receipt whose rows do not agree with each other', async () => {
    // Two lines of the same article, so that quantities can be moved
    // between them without changing the total.
    const sale = await sold([
      [v.espresso, 1],
      [v.espresso, 1],
    ]);
    const ofSale = `where receipt_id = '${sale.receipt.id}'`;
    const inconsistent = { code: '23000', constraint_name: 'receipts_consistency_check' };

    // No lines at all.
    await expect(breaks(`delete from app.receipt_lines ${ofSale}`)).rejects.toMatchObject(
      inconsistent,
    );
    // No tax lines.
    await expect(breaks(`delete from app.receipt_taxes ${ofSale}`)).rejects.toMatchObject(
      inconsistent,
    );
    // Lines that no longer add up to the total. Each row is fine by itself.
    await expect(
      breaks(`delete from app.receipt_lines ${ofSale} and line_number = 2`),
    ).rejects.toMatchObject(inconsistent);
    await expect(
      breaks(
        `update app.receipt_lines set quantity = 2, line_total = unit_price * 2 ${ofSale} and line_number = 1`,
      ),
    ).rejects.toMatchObject(inconsistent);
    // Tax lines that no longer add up to the totals.
    await expect(
      breaks(`update app.receipt_taxes set gross = gross + 1, net = net + 1 ${ofSale}`),
    ).rejects.toMatchObject(inconsistent);
    await expect(
      breaks(`update app.receipt_taxes set net = net + 1, vat = vat - 1 ${ofSale}`),
    ).rejects.toMatchObject(inconsistent);
    // A negative quantity on a sale, with the total kept: 3 and -1 for 1 and 1.
    await expect(
      superuserDb.transaction(async (tx) => {
        await tx.execute(
          sql.raw(
            `update app.receipt_lines set quantity = 3, line_total = unit_price * 3 ${ofSale} and line_number = 1`,
          ),
        );
        await tx.execute(
          sql.raw(
            `update app.receipt_lines set quantity = -1, line_total = -unit_price ${ofSale} and line_number = 2`,
          ),
        );
      }),
    ).rejects.toMatchObject(inconsistent);

    // Nothing of that was kept: the receipt reads as it was issued.
    const read = await inA((tx) => findReceiptById(tx, v.cafe, sale.receipt.id));
    expect(read?.lines).toEqual(sale.lines);
    expect(read?.taxes).toEqual(sale.taxes);
  });

  it('refuses, at commit, a cancellation that is not the negative of a sale', async () => {
    const small = await sold([[v.espresso, 1]]);
    const big = await sold([[v.sandwich, 2]]);
    const stornoOfSmall = await cancelled(small.receipt.id);
    // A ledger entry no receipt uses yet: the reversal of the second sale.
    const spare = await inA((tx) =>
      reverseTransaction(tx, {
        transactionId: big.receipt.transactionId,
        onBehalfOfModule: 'till',
      }),
    );
    if (!isOk(spare)) throw new Error('fixture');

    /** A hand-made copy of the first cancellation, pointed at another receipt. */
    const forge = (cancelsReceiptId: string) =>
      superuserDb.transaction(async (tx) => {
        const made = await tx.execute(sql`select gen_random_uuid()::text as id`);
        const id = (made[0] as { id: string }).id;
        await tx.execute(sql`
          insert into app.receipts (
            id, tenant_id, business_unit_id, legal_entity_id, till_register_id, cash_register_id,
            premises_code, register_code, number_year, number, issued_at, business_date,
            staff_member_id, operator_name, operator_oib, payment_method, currency, total,
            total_net, total_vat, total_consumption_tax, client_request_id, transaction_id,
            kind, cancels_receipt_id, cancellation_reason, shift_id, fiscal_mode
          )
          select
            ${id}::uuid, tenant_id, business_unit_id, legal_entity_id, till_register_id,
            cash_register_id, premises_code, register_code, number_year, 900, issued_at,
            business_date, staff_member_id, operator_name, operator_oib, payment_method, currency,
            total, total_net, total_vat, total_consumption_tax, gen_random_uuid(),
            ${spare.value.transaction.id}::uuid, kind, ${cancelsReceiptId}::uuid,
            cancellation_reason, shift_id, fiscal_mode
          from app.receipts where id = ${stornoOfSmall.receipt.id}
        `);
        await tx.execute(sql`
          insert into app.receipt_lines (
            tenant_id, receipt_id, line_number, article_id, article_name, article_group_name,
            quantity, unit_price, line_total, tax_class_id, vat_rate_bp, consumption_tax_rate_bp
          )
          select tenant_id, ${id}::uuid, line_number, article_id, article_name, article_group_name,
            quantity, unit_price, line_total, tax_class_id, vat_rate_bp, consumption_tax_rate_bp
          from app.receipt_lines where receipt_id = ${stornoOfSmall.receipt.id}
        `);
        await tx.execute(sql`
          insert into app.receipt_taxes (
            tenant_id, receipt_id, vat_rate_bp, consumption_tax_rate_bp, gross, net, vat,
            consumption_tax
          )
          select tenant_id, ${id}::uuid, vat_rate_bp, consumption_tax_rate_bp, gross, net, vat,
            consumption_tax
          from app.receipt_taxes where receipt_id = ${stornoOfSmall.receipt.id}
        `);
      });
    const inconsistent = { code: '23000', constraint_name: 'receipts_consistency_check' };

    // -1.80 offered as the cancellation of a sale of 8.40.
    await expect(forge(big.receipt.id)).rejects.toMatchObject({
      ...inconsistent,
      message: expect.stringContaining('is not the negative of'),
    });
    // A cancellation of a cancellation.
    await expect(forge(stornoOfSmall.receipt.id)).rejects.toMatchObject({
      ...inconsistent,
      message: expect.stringContaining('which is not a sale'),
    });
    expect(await countOf('receipts')).toBe(3);
  });

  it('gives the application no way to change what a receipt is or what it cancels', async () => {
    const sale = await round();
    await cancelled(sale.receipt.id);
    for (const assignment of [
      "kind = 'sale'",
      'cancels_receipt_id = null',
      "cancellation_reason = 'changed my mind'",
    ]) {
      await expect(
        inA((tx) => tx.execute(sql.raw(`update app.receipts set ${assignment}`))),
        assignment,
      ).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('hides one tenant’s cancellations from another', async () => {
    const sale = await round();
    const storno = await cancelled(sale.receipt.id);
    const theirs = await asB(() =>
      withTenantTx(userDb, (tx) => findReceiptById(tx, v.cafe, storno.receipt.id)),
    );
    expect(theirs).toBeNull();
  });
});
