import { randomUUID } from 'node:crypto';
import { deactivateArticle } from '@bi/catalog';
import {
  type ArticleId,
  type BusinessUnitId,
  type TillRegisterId,
  isErr,
  isOk,
  money,
  unsafeArticleId,
  unsafeReceiptId,
  unsafeTillRegisterId,
} from '@bi/core';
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
  reactivateAccount,
  summarizeRevenueAndExpenses,
  updateBusinessPremises,
  updateCashRegister,
} from '@bi/financial';
import { businessUnitLookup } from '@bi/org';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type FiscalizationPort,
  type FiscalizationRequest,
  type IssueReceiptInput,
  type IssuedReceipt,
  NOT_FISCALIZED_NOTICE,
  type TillDeps,
  attachTillRegister,
  deactivateTillRegister,
  findReceiptById,
  fiscalizeReceipt,
  formatReceiptNumber,
  issueReceipt,
  listReceipts,
  readReceiptIssuer,
  setRegisterFirstNumber,
  setTillSettings,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import { TILL_TENANT_A, cleanupTillTestData, ensureTestTenants } from './helpers/test-tenants.js';
import {
  OIB_COMPANY,
  OIB_SECOND_WAITER,
  OIB_WAITER,
  type TestClock,
  UNKNOWN_ID,
  type Venue,
  article,
  articleGroup,
  asA,
  asB,
  businessUnit,
  cashRegister,
  logIn,
  openShift,
  staffMember,
  taxClass,
  testClock,
  tillDeps,
  venue,
} from './helpers/venue.js';

/**
 * Selling, against the real database with `financial`, `org` and
 * `catalog` wired in as the composition root wires them. The rules
 * under test are docs/modules/till.md, "Issuing a receipt", and
 * ADR 0022.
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

/** The input of a sale at the fixture cafe, with a fresh client request id. */
function sale(lines: Lines, overrides: Partial<IssueReceiptInput> = {}): IssueReceiptInput {
  return {
    businessUnitId: v.cafe,
    staffSessionToken: v.token,
    tillRegisterId: v.register.id,
    paymentMethod: 'cash',
    clientRequestId: randomUUID(),
    lines: lines.map(([articleId, quantity]) => ({ articleId, quantity })),
    ...overrides,
  };
}

function sell(lines: Lines, overrides: Partial<IssueReceiptInput> = {}, using: TillDeps = deps) {
  return asA(() => issueReceipt(userDb, using, sale(lines, overrides)));
}

/** Sell and insist that it worked. */
async function sold(
  lines: Lines,
  overrides: Partial<IssueReceiptInput> = {},
  using: TillDeps = deps,
): Promise<IssuedReceipt> {
  const r = await sell(lines, overrides, using);
  if (!isOk(r)) throw new Error(`expected a receipt, got ${JSON.stringify(r.error)}`);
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

describe('issuing a receipt', () => {
  it('stores the sale with prices, tax and the operator copied onto it', async () => {
    const issued = await sold([
      [v.espresso, 2],
      [v.sandwich, 1],
      [v.beer, 1],
    ]);
    const { receipt, lines, taxes } = issued;

    expect(issued.repeated).toBe(false);
    expect(issued.fiscalizationFault).toBeNull();
    expect(receipt).toMatchObject({
      tenantId: TILL_TENANT_A,
      businessUnitId: v.cafe,
      legalEntityId: v.company,
      tillRegisterId: v.register.id,
      cashRegisterId: v.cashRegisterId,
      premisesCode: 'POSL1',
      registerCode: '1',
      numberYear: 2026,
      number: 1,
      issuedAt: clock.now,
      businessDate: day('2026-12-08'),
      staffMemberId: v.waiter,
      operatorName: 'Ana',
      operatorOib: OIB_WAITER,
      paymentMethod: 'cash',
      total: eur(1130n),
      totalNet: eur(926n),
      totalVat: eur(187n),
      totalConsumptionTax: eur(17n),
    });
    expect(formatReceiptNumber(receipt)).toBe('1/POSL1/1');

    expect(lines).toEqual([
      {
        lineNumber: 1,
        articleId: v.espresso,
        articleName: 'Espresso',
        articleGroupName: 'Pića',
        quantity: 2,
        unitPrice: eur(180n),
        lineTotal: eur(360n),
        taxClassId: v.drinksTax,
        vatRateBp: 2500,
        consumptionTaxRateBp: 300,
        passThroughAccountId: null,
      },
      {
        lineNumber: 2,
        articleId: v.sandwich,
        articleName: 'Sendvič',
        articleGroupName: 'Hrana',
        quantity: 1,
        unitPrice: eur(420n),
        lineTotal: eur(420n),
        taxClassId: v.foodTax,
        vatRateBp: 1300,
        consumptionTaxRateBp: 0,
        passThroughAccountId: null,
      },
      {
        lineNumber: 3,
        articleId: v.beer,
        articleName: 'Pivo',
        articleGroupName: 'Pića',
        quantity: 1,
        unitPrice: eur(350n),
        lineTotal: eur(350n),
        taxClassId: v.drinksTax,
        vatRateBp: 2500,
        consumptionTaxRateBp: 300,
        passThroughAccountId: null,
      },
    ]);

    // One tax line per pair of rates: the two drinks lines are one group.
    expect(taxes).toEqual([
      {
        vatRateBp: 1300,
        consumptionTaxRateBp: 0,
        gross: eur(420n),
        net: eur(372n),
        vat: eur(48n),
        consumptionTax: eur(0n),
      },
      {
        vatRateBp: 2500,
        consumptionTaxRateBp: 300,
        gross: eur(710n),
        net: eur(554n),
        vat: eur(139n),
        consumptionTax: eur(17n),
      },
    ]);

    // What is read back later is what was handed out.
    const read = await inA((tx) => findReceiptById(tx, v.cafe, receipt.id));
    expect(read).toEqual({ receipt, lines, taxes, cancels: null, cancelledBy: null });
    expect(receipt).toMatchObject({
      kind: 'sale',
      cancelsReceiptId: null,
      cancellationReason: null,
      cancelledByReceiptId: null,
    });
  });

  it('posts the sale to the ledger with the receipt as its cause', async () => {
    const { receipt } = await sold([
      [v.espresso, 2],
      [v.sandwich, 1],
      [v.beer, 1],
    ]);

    const transaction = await inA((tx) => findTransactionById(tx, receipt.transactionId));
    expect(transaction).toMatchObject({
      legalEntityId: v.company,
      effectiveDate: day('2026-12-08'),
      currency: 'EUR',
      sourceKind: 'module_document',
      sourceModule: 'till',
      sourceId: receipt.id,
      status: 'posted',
      description: 'Receipt 1/POSL1/1',
    });

    const legs = await inA((tx) => findTransactionLegsByTransactionId(tx, receipt.transactionId));
    const tags = {
      'org.unit_id': v.cafe,
      'till.receipt_id': receipt.id,
      'till.payment_method': 'cash',
    };
    expect(legs.map((l) => [l.direction, l.accountId, l.amount, l.cashRegisterId, l.tags])).toEqual(
      [
        // Cash goes to the register's own account, and the leg names the register.
        ['debit', v.accounts.cash, 1130n, v.cashRegisterId, tags],
        ['credit', v.accounts.revenue, 926n, null, tags],
        ['credit', v.accounts.vat, 187n, null, tags],
        ['credit', v.accounts.consumptionTax, 17n, null, tags],
      ],
    );
  });

  it('debits card receivables for a card payment, naming no register', async () => {
    const { receipt } = await sold([[v.sandwich, 2]], { paymentMethod: 'card' });
    expect(receipt.paymentMethod).toBe('card');

    const legs = await inA((tx) => findTransactionLegsByTransactionId(tx, receipt.transactionId));
    expect(legs.map((l) => [l.direction, l.accountId, l.amount, l.cashRegisterId])).toEqual([
      ['debit', v.accounts.cardReceivables, 840n, null],
      // 840 × 1300 / 11300 = 96.64 → 97. No consumption tax: no leg for it.
      ['credit', v.accounts.revenue, 743n, null],
      ['credit', v.accounts.vat, 97n, null],
    ]);
    expect(legs.every((l) => l.tags['till.payment_method'] === 'card')).toBe(true);
  });

  it('puts the sale into the owner’s figures, without the tax', async () => {
    await sold([
      [v.espresso, 2],
      [v.sandwich, 1],
      [v.beer, 1],
    ]);
    await sold([[v.sandwich, 2]], { paymentMethod: 'card' });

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
        revenue: eur(926n + 743n),
        expenses: eur(0n),
      },
    ]);
  });

  it('treats two tax classes with the same rates as one group, and rounds per group', async () => {
    // Three lines of 0.99 at 25 %, from two tax classes with those rates.
    const plain = await taxClass(userDb, asA, v.company, 'Opća stopa', 2500);
    const alsoPlain = await taxClass(userDb, asA, v.company, 'Opća stopa 2', 2500);
    const gum = await article(userDb, asA, v.cafe, v.food, 'Žvake', 99n, plain);
    const mints = await article(userDb, asA, v.cafe, v.food, 'Bomboni', 99n, alsoPlain);

    const { receipt, taxes } = await sold([
      [gum, 1],
      [mints, 1],
      [gum, 1],
    ]);
    expect(taxes).toHaveLength(1);
    // Per line it would be 20 + 20 + 20. For the group: 297 × 0.2 = 59.4 → 59.
    expect(receipt.totalVat).toEqual(eur(59n));
    expect(receipt.totalNet).toEqual(eur(238n));
  });

  it('sells a free article next to a paid one, and refuses a receipt for nothing', async () => {
    const water = await article(userDb, asA, v.cafe, v.drinks, 'Čaša vode', 0n, v.drinksTax);

    const { receipt, lines } = await sold([
      [water, 2],
      [v.espresso, 1],
    ]);
    expect(lines.map((l) => l.lineTotal)).toEqual([eur(0n), eur(180n)]);
    expect(receipt.total).toEqual(eur(180n));

    const nothing = await sell([[water, 3]]);
    expect(isErr(nothing) && nothing.error).toEqual({ kind: 'ZeroTotal' });
  });

  it('reads prices at the moment of the sale and keeps them on the receipt', async () => {
    const first = await sold([[v.espresso, 1]]);

    // The price list changes; the receipt does not.
    await superuserDb.execute(
      sql`update app.articles set price_amount = 200, name = 'Espresso veliki' where id = ${v.espresso}`,
    );
    const second = await sold([[v.espresso, 1]]);
    expect(second.lines[0]).toMatchObject({ articleName: 'Espresso veliki', unitPrice: eur(200n) });

    const firstAgain = await inA((tx) => findReceiptById(tx, v.cafe, first.receipt.id));
    expect(firstAgain?.lines[0]).toMatchObject({ articleName: 'Espresso', unitPrice: eur(180n) });
    expect(firstAgain?.receipt.total).toEqual(eur(180n));
  });
});

describe('receipt numbers', () => {
  it('run 1, 2, 3 on a register, and separately on each register', async () => {
    const secondCash = await cashRegister(userDb, asA, v.premisesId, '2', v.accounts.cash);
    const second = await asA(() =>
      attachTillRegister(userDb, deps, { businessUnitId: v.cafe, cashRegisterId: secondCash }),
    );
    if (!isOk(second)) throw new Error('fixture');
    await openShift(userDb, asA, clock, v.cafe, second.value.id, v.token);

    const a1 = await sold([[v.espresso, 1]]);
    const b1 = await sold([[v.espresso, 1]], { tillRegisterId: second.value.id });
    const a2 = await sold([[v.beer, 1]]);
    const a3 = await sold([[v.beer, 1]]);
    const b2 = await sold([[v.beer, 1]], { tillRegisterId: second.value.id });

    expect([a1, a2, a3].map((r) => formatReceiptNumber(r.receipt))).toEqual([
      '1/POSL1/1',
      '2/POSL1/1',
      '3/POSL1/1',
    ]);
    expect([b1, b2].map((r) => formatReceiptNumber(r.receipt))).toEqual(['1/POSL1/2', '2/POSL1/2']);
  });

  it('start from the first number set for the year, and that number cannot be set afterwards', async () => {
    const set = (year: number, firstNumber: number) =>
      asA(() =>
        setRegisterFirstNumber(userDb, deps, {
          businessUnitId: v.cafe,
          tillRegisterId: v.register.id,
          year,
          firstNumber,
        }),
      );
    expect(isOk(await set(2026, 4712))).toBe(true);

    const first = await sold([[v.espresso, 1]]);
    const next = await sold([[v.espresso, 1]]);
    expect([first.receipt.number, next.receipt.number]).toEqual([4712, 4713]);

    const tooLate = await set(2026, 1);
    expect(isErr(tooLate) && tooLate.error).toEqual({
      kind: 'RegisterAlreadyIssuedInYear',
      year: 2026,
      lastNumber: 4713,
    });
    // Next year is still open.
    expect(isOk(await set(2027, 500))).toBe(true);
  });

  it('restart with the calendar year of the real time, while the business day and the ledger keep their own date', async () => {
    // A night club whose business day starts at 06:00, on New Year's Eve.
    const club = await businessUnit(userDb, asA, v.company, 'Klub Aurora', {
      businessDayStartHour: 6,
    });
    expect(
      isOk(
        await asA(() =>
          setTillSettings(userDb, deps, {
            businessUnitId: club,
            revenueAccountId: v.accounts.revenue,
            vatAccountId: v.accounts.vat,
            consumptionTaxAccountId: v.accounts.consumptionTax,
            cardReceivablesAccountId: v.accounts.cardReceivables,
          }),
        ),
      ),
    ).toBe(true);
    const clubCash = await cashRegister(userDb, asA, v.premisesId, '5', v.accounts.cash);
    const clubRegister = await asA(() =>
      attachTillRegister(userDb, deps, { businessUnitId: club, cashRegisterId: clubCash }),
    );
    if (!isOk(clubRegister)) throw new Error('fixture');
    const bar = await articleGroup(userDb, asA, club, 'Bar');
    const gin = await article(userDb, asA, club, bar, 'Gin tonic', 900n, v.drinksTax);
    const barman = await staffMember(userDb, asA, 'Marko', OIB_SECOND_WAITER, [club]);

    const at = async (iso: string) => {
      clock.now = new Date(iso);
      return sold([[gin, 1]], {
        businessUnitId: club,
        tillRegisterId: clubRegister.value.id,
        staffSessionToken: token,
      });
    };

    // 23:30 in Zagreb on 31 December.
    clock.now = new Date('2026-12-31T22:30:00.000Z');
    const token = await logIn(userDb, asA, clock, club, barman);
    await openShift(userDb, asA, clock, club, clubRegister.value.id, token);
    const before = await at('2026-12-31T22:30:00.000Z');
    // 00:30 on 1 January: a new year for the number, the same night for the books.
    const after = await at('2026-12-31T23:30:00.000Z');
    // 07:00 on 1 January: the next business day has begun.
    const morning = await at('2027-01-01T06:00:00.000Z');

    expect(
      [before, after, morning].map((r) => [
        r.receipt.numberYear,
        r.receipt.number,
        r.receipt.businessDate,
      ]),
    ).toEqual([
      [2026, 1, day('2026-12-31')],
      [2027, 1, day('2026-12-31')],
      [2027, 2, day('2027-01-01')],
    ]);

    const entry = await inA((tx) => findTransactionById(tx, after.receipt.transactionId));
    expect(entry?.effectiveDate).toEqual(day('2026-12-31'));
    expect(after.receipt.issuedAt).toEqual(new Date('2026-12-31T23:30:00.000Z'));
  });

  it('have no gaps and no duplicates when many sales hit one register at once', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => sell([[i % 2 === 0 ? v.espresso : v.beer, 1]])),
    );
    const numbers = results.map((r) => {
      if (!isOk(r)) throw new Error(`sale failed: ${JSON.stringify(r.error)}`);
      return r.value.receipt.number;
    });
    expect([...numbers].sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect(await countOf('receipts')).toBe(12);
    expect(await countOf('transactions')).toBe(12);
  });
});

describe('a sale is all or nothing', () => {
  it('stores nothing and uses no number when the ledger refuses the entry', async () => {
    expect(isOk(await asA(() => deactivateAccount(userDb, v.accounts.revenue)))).toBe(true);

    const refused = await sell([[v.espresso, 1]]);
    expect(isErr(refused) && refused.error).toMatchObject({
      kind: 'LedgerRefused',
      error: { kind: 'AccountInactive', accountId: v.accounts.revenue },
    });
    expect(await countOf('receipts')).toBe(0);
    expect(await countOf('receipt_lines')).toBe(0);
    expect(await countOf('transactions')).toBe(0);

    expect(isOk(await asA(() => reactivateAccount(userDb, v.accounts.revenue)))).toBe(true);
    const { receipt } = await sold([[v.espresso, 1]]);
    expect(receipt.number).toBe(1);
  });

  it('reports a closed accounting period by name', async () => {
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

    // A sale whose business day is in November, which cannot happen
    // while the clock runs forwards; here it is moved back.
    clock.now = new Date('2026-11-15T10:00:00.000Z');
    const token = await logIn(userDb, asA, clock, v.cafe, v.waiter);
    const refused = await sell([[v.espresso, 1]], { staffSessionToken: token });
    expect(isErr(refused) && refused.error).toEqual({
      kind: 'AccountingPeriodClosed',
      businessDate: day('2026-11-15'),
      periodId: november.value.id,
    });
    expect(await countOf('receipts')).toBe(0);
    expect(await countOf('transactions')).toBe(0);
  });

  it('takes the ledger entry back when storing the receipt fails after it', async () => {
    // An article lookup that hands over a name no receipt line accepts:
    // the ledger entry is posted, then the insert of the lines fails.
    const broken: TillDeps = {
      ...deps,
      articles: {
        async findArticles(tx, businessUnitId, ids) {
          const found = await deps.articles.findArticles(tx, businessUnitId, ids);
          return found.map((a) => ({ ...a, name: 'x'.repeat(200) }));
        },
      },
    };
    await expect(sell([[v.espresso, 1]], {}, broken)).rejects.toMatchObject({
      constraint_name: 'receipt_lines_article_name_check',
    });
    expect(await countOf('receipts')).toBe(0);
    expect(await countOf('transactions')).toBe(0);
    expect(await countOf('transaction_legs')).toBe(0);

    // The number it would have had is still free.
    const { receipt } = await sold([[v.espresso, 1]]);
    expect(receipt.number).toBe(1);
  });
});

describe('a repeated request', () => {
  it('returns the receipt already issued and issues nothing', async () => {
    const input = sale([[v.espresso, 2]]);
    const first = await asA(() => issueReceipt(userDb, deps, input));
    // The retry does not even have to say the same thing.
    const retry = await asA(() =>
      issueReceipt(userDb, deps, { ...input, lines: [{ articleId: v.beer, quantity: 9 }] }),
    );
    if (!isOk(first) || !isOk(retry)) throw new Error('expected two answers');

    expect(first.value.repeated).toBe(false);
    expect(retry.value.repeated).toBe(true);
    expect(retry.value.receipt).toEqual(first.value.receipt);
    expect(retry.value.lines).toEqual(first.value.lines);
    expect(await countOf('receipts')).toBe(1);
    expect(await countOf('transactions')).toBe(1);

    // The next sale continues the sequence as if the retry never came.
    expect((await sold([[v.beer, 1]])).receipt.number).toBe(2);
  });

  it('yields one receipt when two copies of a request arrive together', async () => {
    const input = sale([[v.espresso, 1]]);
    const [a, b] = await Promise.all([
      asA(() => issueReceipt(userDb, deps, input)),
      asA(() => issueReceipt(userDb, deps, input)),
    ]);
    if (!isOk(a) || !isOk(b)) throw new Error('expected two answers');

    expect(a.value.receipt.id).toBe(b.value.receipt.id);
    expect([a.value.repeated, b.value.repeated].sort()).toEqual([false, true]);
    expect(await countOf('receipts')).toBe(1);
    expect(await countOf('transactions')).toBe(1);
  });

  it('is a matter of the business unit: another unit may use the same id', async () => {
    const restaurant = await secondUnit();
    const clientRequestId = randomUUID();
    const here = await sold([[v.espresso, 1]], { clientRequestId });
    const there = await sold([[restaurant.soup, 1]], {
      clientRequestId,
      businessUnitId: restaurant.unit,
      tillRegisterId: restaurant.registerId,
      staffSessionToken: restaurant.token,
    });
    expect(there.repeated).toBe(false);
    expect(there.receipt.id).not.toBe(here.receipt.id);
  });

  it('must carry a UUID; anything else is a bug in the caller', async () => {
    await expect(sell([[v.espresso, 1]], { clientRequestId: 'sale-17' })).rejects.toThrow(
      /clientRequestId/,
    );
  });
});

/** A second unit of the same company that can sell: its own register, article and waiter. */
async function secondUnit(): Promise<{
  unit: BusinessUnitId;
  registerId: TillRegisterId;
  soup: ArticleId;
  token: string;
}> {
  const unit = await businessUnit(userDb, asA, v.company, 'Restoran');
  const settings = await asA(() =>
    setTillSettings(userDb, deps, {
      businessUnitId: unit,
      revenueAccountId: v.accounts.revenue,
      vatAccountId: v.accounts.vat,
      consumptionTaxAccountId: v.accounts.consumptionTax,
      cardReceivablesAccountId: v.accounts.cardReceivables,
    }),
  );
  const cash = await cashRegister(userDb, asA, v.premisesId, '9', v.accounts.cash);
  const register = await asA(() =>
    attachTillRegister(userDb, deps, { businessUnitId: unit, cashRegisterId: cash }),
  );
  if (!isOk(settings) || !isOk(register)) throw new Error('fixture');
  const kitchen = await articleGroup(userDb, asA, unit, 'Kuhinja');
  const soup = await article(userDb, asA, unit, kitchen, 'Juha', 500n, v.foodTax);
  const cook = await staffMember(userDb, asA, 'Iva', OIB_SECOND_WAITER, [unit]);
  const token = await logIn(userDb, asA, clock, unit, cook);
  await openShift(userDb, asA, clock, unit, register.value.id, token);
  return { unit, registerId: register.value.id, soup, token };
}

describe('what a sale is refused for', () => {
  it('a staff session that is not valid here: unknown, of another unit, or expired', async () => {
    const garbage = await sell([[v.espresso, 1]], { staffSessionToken: 'not-a-token' });
    expect(isErr(garbage) && garbage.error).toEqual({ kind: 'StaffSessionNotValid' });

    const restaurant = await secondUnit();
    const borrowed = await sell([[v.espresso, 1]], { staffSessionToken: restaurant.token });
    expect(isErr(borrowed) && borrowed.error).toEqual({ kind: 'StaffSessionNotValid' });

    clock.now = new Date('2026-12-09T03:00:00.000Z'); // 17 hours after log-in
    const expired = await sell([[v.espresso, 1]]);
    expect(isErr(expired) && expired.error).toEqual({ kind: 'StaffSessionNotValid' });

    expect(await countOf('receipts')).toBe(0);
  });

  it('a staff member without an OIB', async () => {
    const temp = await staffMember(userDb, asA, 'Novi', null, [v.cafe]);
    const token = await logIn(userDb, asA, clock, v.cafe, temp);
    const r = await sell([[v.espresso, 1]], { staffSessionToken: token });
    expect(isErr(r) && r.error).toEqual({ kind: 'StaffMemberHasNoOib', staffMemberId: temp });
  });

  it('a unit whose till is not set up', async () => {
    const bistro = await businessUnit(userDb, asA, v.company, 'Bistro');
    const waiter = await staffMember(userDb, asA, 'Iva', OIB_SECOND_WAITER, [bistro]);
    const token = await logIn(userDb, asA, clock, bistro, waiter);
    const r = await sell([[v.espresso, 1]], { businessUnitId: bistro, staffSessionToken: token });
    expect(isErr(r) && r.error).toEqual({ kind: 'TillNotSetUp', businessUnitId: bistro });
  });

  it('a register that is unknown or belongs to another unit', async () => {
    const unknown = unsafeTillRegisterId(UNKNOWN_ID);
    const missing = await sell([[v.espresso, 1]], { tillRegisterId: unknown });
    expect(isErr(missing) && missing.error).toEqual({
      kind: 'TillRegisterNotFound',
      tillRegisterId: unknown,
    });

    const restaurant = await secondUnit();
    const theirs = await sell([[v.espresso, 1]], { tillRegisterId: restaurant.registerId });
    expect(isErr(theirs) && theirs.error).toEqual({
      kind: 'TillRegisterNotFound',
      tillRegisterId: restaurant.registerId,
    });
  });

  it('a register that cannot be sold from, with the reason', async () => {
    const reasonOf = async () => {
      const r = await sell([[v.espresso, 1]]);
      return isErr(r) && r.error.kind === 'TillRegisterNotUsable' ? r.error.reason : r;
    };

    expect(
      isOk(
        await asA(() => updateCashRegister(userDb, v.cashRegisterId, { linkedAccountId: null })),
      ),
    ).toBe(true);
    expect(await reasonOf()).toBe('no_linked_account');

    expect(isOk(await asA(() => deactivateBusinessPremises(userDb, v.premisesId)))).toBe(true);
    expect(await reasonOf()).toBe('premises_inactive');

    expect(isOk(await asA(() => deactivateCashRegister(userDb, v.cashRegisterId)))).toBe(true);
    expect(await reasonOf()).toBe('cash_register_inactive');

    expect(isOk(await asA(() => deactivateTillRegister(userDb, deps, v.cafe, v.register.id)))).toBe(
      true,
    );
    expect(await reasonOf()).toBe('till_register_inactive');

    expect(await countOf('receipts')).toBe(0);
  });

  it('no lines, or a quantity that is not a whole number from 1 to 9999', async () => {
    const empty = await sell([]);
    expect(isErr(empty) && empty.error).toEqual({ kind: 'NoLines' });

    for (const quantity of [0, -1, 1.5, 10_000, Number.NaN]) {
      const r = await sell([
        [v.espresso, 1],
        [v.beer, quantity],
      ]);
      expect(isErr(r) && r.error, String(quantity)).toEqual({
        kind: 'InvalidQuantity',
        lineNumber: 2,
      });
    }
    expect(isOk(await sell([[v.espresso, 9999]]))).toBe(true);
  });

  it('an article that is unknown, of another unit, or no longer sold', async () => {
    const unknown = unsafeArticleId(UNKNOWN_ID);
    const missing = await sell([
      [v.espresso, 1],
      [unknown, 1],
    ]);
    expect(isErr(missing) && missing.error).toEqual({
      kind: 'ArticleNotFound',
      lineNumber: 2,
      articleId: unknown,
    });

    const restaurant = await secondUnit();
    const theirs = await sell([[restaurant.soup, 1]]);
    expect(isErr(theirs) && theirs.error).toEqual({
      kind: 'ArticleNotFound',
      lineNumber: 1,
      articleId: restaurant.soup,
    });

    const catalogDeps = { businessUnits: businessUnitLookup };
    expect(isOk(await asA(() => deactivateArticle(userDb, catalogDeps, v.cafe, v.beer)))).toBe(
      true,
    );
    const retired = await sell([[v.beer, 1]]);
    expect(isErr(retired) && retired.error).toEqual({
      kind: 'ArticleInactive',
      lineNumber: 1,
      articleId: v.beer,
    });
  });

  it('an article priced in another currency than the register’s', async () => {
    const cocktail = await article(
      userDb,
      asA,
      v.cafe,
      v.drinks,
      'Cocktail',
      900n,
      v.drinksTax,
      'USD',
    );
    const r = await sell([[cocktail, 1]]);
    expect(isErr(r) && r.error).toEqual({
      kind: 'ArticleCurrencyMismatch',
      lineNumber: 1,
      articleId: cocktail,
      articleCurrency: 'USD',
      registerCurrency: 'EUR',
    });
  });

  it('an article whose tax class was deactivated', async () => {
    expect(isOk(await asA(() => deactivateTaxClass(userDb, v.foodTax)))).toBe(true);
    const r = await sell([
      [v.espresso, 1],
      [v.sandwich, 1],
    ]);
    expect(isErr(r) && r.error).toEqual({
      kind: 'TaxClassInactive',
      lineNumber: 2,
      articleId: v.sandwich,
      taxClassId: v.foodTax,
    });
    // The drinks class is fine, so drinks still sell.
    expect(isOk(await sell([[v.espresso, 1]]))).toBe(true);
  });
});

describe('fiscalization', () => {
  it('fiscalizes the receipt after it is stored, in simulated mode, and says so', async () => {
    const { receipt } = await sold([[v.espresso, 1]]);
    expect(receipt).toMatchObject({
      fiscalStatus: 'fiscalized',
      fiscalMode: 'simulated',
      fiscalizedAt: clock.now,
      fiscalAttempts: 1,
      fiscalLastError: null,
    });
    expect(receipt.zki).toMatch(/^[0-9a-f]{32}$/);
    expect(receipt.jir).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    // What every screen and printout of such a receipt must carry.
    expect(NOT_FISCALIZED_NOTICE).toBe('OVO NIJE FISKALIZIRANI RAČUN');
  });

  it('keeps the sale when the receipt is refused, and records why', async () => {
    // A VAT rate the tax authority does not know.
    const odd = await taxClass(userDb, asA, v.company, 'Čudna stopa', 1000);
    const thing = await article(userDb, asA, v.cafe, v.food, 'Nešto', 500n, odd);

    const issued = await sold([[thing, 1]]);
    expect(issued.fiscalizationFault).toBeNull();
    expect(issued.receipt).toMatchObject({
      number: 1,
      fiscalStatus: 'pending',
      fiscalMode: 'simulated',
      jir: null,
      fiscalizedAt: null,
      fiscalAttempts: 1,
      fiscalLastError: {
        kind: 'rejected',
        code: 'vat_rate_not_allowed',
        at: clock.now.toISOString(),
      },
    });
    expect(issued.receipt.zki).toMatch(/^[0-9a-f]{32}$/);
    // The sale stands: it is in the ledger, and the next one follows it.
    expect(await countOf('transactions')).toBe(1);
    expect((await sold([[v.espresso, 1]])).receipt.number).toBe(2);
  });

  it('keeps the sale when fiscalization cannot be reached, and delivers it late on the next try', async () => {
    const down: FiscalizationPort = {
      mode: 'simulated',
      async fiscalize() {
        throw new Error('connection refused');
      },
    };
    const issued = await sold([[v.espresso, 1]], {}, { ...deps, fiscalization: down });
    expect(issued.receipt).toMatchObject({
      fiscalStatus: 'pending',
      zki: null,
      jir: null,
      fiscalAttempts: 1,
      fiscalLastError: { kind: 'unavailable', code: 'unavailable', message: 'connection refused' },
    });

    // Later it works. The request says the receipt is late.
    const seen: FiscalizationRequest[] = [];
    const up: FiscalizationPort = {
      mode: 'simulated',
      async fiscalize(request) {
        seen.push(request);
        return deps.fiscalization.fiscalize(request);
      },
    };
    clock.now = new Date('2026-12-08T10:20:00.000Z');
    const retryDeps = { ...deps, fiscalization: up };
    const retried = await asA(() => fiscalizeReceipt(userDb, retryDeps, v.cafe, issued.receipt.id));
    expect(isOk(retried) && retried.value.receipt).toMatchObject({
      fiscalStatus: 'fiscalized',
      fiscalizedAt: clock.now,
      fiscalAttempts: 2,
      fiscalLastError: null,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      receiptId: issued.receipt.id,
      taxpayerOib: '18683136487',
      operatorOib: OIB_WAITER,
      issuedAt: issued.receipt.issuedAt,
      number: 1,
      premisesCode: 'POSL1',
      registerCode: '1',
      paymentMethod: 'cash',
      total: eur(180n),
      lateDelivery: true,
    });
    expect(seen[0]?.taxes).toEqual(issued.taxes);

    // A fiscalized receipt is not sent again, and keeps its JIR.
    const jir = isOk(retried) ? retried.value.receipt.jir : null;
    const again = await asA(() => fiscalizeReceipt(userDb, retryDeps, v.cafe, issued.receipt.id));
    expect(seen).toHaveLength(1);
    expect(isOk(again) && again.value.receipt.jir).toBe(jir);
  });

  it('hands the receipt back even when the step after the sale fails outright', async () => {
    const faulty: TillDeps = {
      ...deps,
      legalEntities: {
        async findLegalEntity() {
          throw new Error('database went away');
        },
      },
    };
    const issued = await sold([[v.espresso, 1]], {}, faulty);
    expect(issued.fiscalizationFault).toMatchObject({ error: { message: 'database went away' } });
    expect(issued.receipt).toMatchObject({ number: 1, fiscalStatus: 'pending', fiscalAttempts: 0 });
    expect(await countOf('receipts')).toBe(1);
    expect(await countOf('transactions')).toBe(1);
  });

  it('does not find a receipt through another unit or another tenant', async () => {
    const { receipt } = await sold([[v.espresso, 1]]);
    const restaurant = await secondUnit();

    const viaOtherUnit = await asA(() =>
      fiscalizeReceipt(userDb, deps, restaurant.unit, receipt.id),
    );
    expect(isErr(viaOtherUnit) && viaOtherUnit.error).toEqual({
      kind: 'ReceiptNotFound',
      id: receipt.id,
    });
    const viaOtherTenant = await asB(() => fiscalizeReceipt(userDb, deps, v.cafe, receipt.id));
    expect(isErr(viaOtherTenant) && viaOtherTenant.error.kind).toBe('ReceiptNotFound');

    const unknown = unsafeReceiptId(UNKNOWN_ID);
    const missing = await asA(() => fiscalizeReceipt(userDb, deps, v.cafe, unknown));
    expect(isErr(missing) && missing.error).toEqual({ kind: 'ReceiptNotFound', id: unknown });
  });
});

describe('reading receipts', () => {
  it('lists a unit’s receipts newest first, in pages', async () => {
    const ids: string[] = [];
    for (let minute = 0; minute < 5; minute++) {
      clock.now = new Date(Date.UTC(2026, 11, 8, 10, minute));
      ids.push((await sold([[v.espresso, 1]])).receipt.id);
    }
    const newestFirst = [...ids].reverse();

    const firstPage = await inA((tx) => listReceipts(tx, v.cafe, {}, null, 2));
    expect(firstPage.receipts.map((r) => r.id)).toEqual(newestFirst.slice(0, 2));
    expect(firstPage.nextCursor).not.toBeNull();

    const secondPage = await inA((tx) => listReceipts(tx, v.cafe, {}, firstPage.nextCursor, 2));
    const lastPage = await inA((tx) => listReceipts(tx, v.cafe, {}, secondPage.nextCursor, 2));
    expect([...secondPage.receipts, ...lastPage.receipts].map((r) => r.id)).toEqual(
      newestFirst.slice(2),
    );
    expect(lastPage.nextCursor).toBeNull();
  });

  it('filters by business day, register and staff member', async () => {
    const secondCash = await cashRegister(userDb, asA, v.premisesId, '2', v.accounts.cash);
    const second = await asA(() =>
      attachTillRegister(userDb, deps, { businessUnitId: v.cafe, cashRegisterId: secondCash }),
    );
    if (!isOk(second)) throw new Error('fixture');
    await openShift(userDb, asA, clock, v.cafe, second.value.id, v.token);
    const colleague = await staffMember(userDb, asA, 'Iva', OIB_SECOND_WAITER, [v.cafe]);
    const colleagueToken = await logIn(userDb, asA, clock, v.cafe, colleague);

    // A minute apart: receipts issued in the same instant are listed in
    // the order of their ids, which says nothing a test can rely on.
    const monday = await sold([[v.espresso, 1]]);
    clock.now = new Date('2026-12-08T10:01:00.000Z');
    const otherRegister = await sold([[v.espresso, 1]], { tillRegisterId: second.value.id });
    clock.now = new Date('2026-12-08T10:02:00.000Z');
    const byColleague = await sold([[v.espresso, 1]], { staffSessionToken: colleagueToken });
    clock.now = new Date('2026-12-09T09:00:00.000Z');
    const token = await logIn(userDb, asA, clock, v.cafe, v.waiter);
    const tuesday = await sold([[v.espresso, 1]], { staffSessionToken: token });

    const idsOf = async (filters: Parameters<typeof listReceipts>[2]) =>
      (await inA((tx) => listReceipts(tx, v.cafe, filters, null, 50))).receipts.map((r) => r.id);

    expect(await idsOf({ businessDateFrom: day('2026-12-09') })).toEqual([tuesday.receipt.id]);
    expect(
      await idsOf({ businessDateFrom: day('2026-12-08'), businessDateTo: day('2026-12-08') }),
    ).toEqual([byColleague.receipt.id, otherRegister.receipt.id, monday.receipt.id]);
    expect(await idsOf({ tillRegisterId: second.value.id })).toEqual([otherRegister.receipt.id]);
    expect(await idsOf({ staffMemberId: colleague })).toEqual([byColleague.receipt.id]);
    expect(await idsOf({})).toHaveLength(4);
  });

  it('shows a unit only its own receipts', async () => {
    const { receipt } = await sold([[v.espresso, 1]]);
    const restaurant = await secondUnit();

    expect(await inA((tx) => findReceiptById(tx, restaurant.unit, receipt.id))).toBeNull();
    const theirs = await inA((tx) => listReceipts(tx, restaurant.unit, {}, null, 50));
    expect(theirs.receipts).toEqual([]);
  });

  it('says who issued a receipt: the company and its premises as they are now, the code as it was', async () => {
    const { receipt } = await sold([[v.espresso, 1]]);
    const receiptsBefore = await countOf('receipts');

    expect(await inA((tx) => readReceiptIssuer(tx, deps, receipt))).toEqual({
      name: 'Ugostiteljstvo d.o.o.',
      oib: OIB_COMPANY,
      premises: {
        code: 'POSL1',
        name: 'Premises POSL1',
        address: { street: 'Trg 1', postalCode: '10000', city: 'Zagreb', country: 'HR' },
      },
    });

    // The names and the address are not stored on a receipt (ADR 0022,
    // "Printing a receipt"): premises renamed and moved since are read as
    // they are today. The code is the receipt's own.
    const moved = await asA(() =>
      updateBusinessPremises(userDb, v.premisesId, {
        name: 'Caffe bar Centar',
        address: { street: 'Nova 2', postalCode: '31000', city: 'Osijek', country: 'HR' },
      }),
    );
    expect(isOk(moved)).toBe(true);
    const later = await inA((tx) => readReceiptIssuer(tx, deps, receipt));
    expect(later.premises).toEqual({
      code: 'POSL1',
      name: 'Caffe bar Centar',
      address: { street: 'Nova 2', postalCode: '31000', city: 'Osijek', country: 'HR' },
    });
    expect(later.name).toBe('Ugostiteljstvo d.o.o.');

    // Reading who issued it issues nothing: a print is not a copy.
    expect(await countOf('receipts')).toBe(receiptsBefore);

    // Another tenant finds neither the receipt nor, asked directly, its company.
    await expect(
      asB(() => withTenantTx(userDb, (tx) => readReceiptIssuer(tx, deps, receipt))),
    ).rejects.toThrow(/the company of receipt/);
  });
});

describe('till migration 0000: what the database itself refuses about receipts', () => {
  it('hides one tenant’s receipts, lines and tax lines from another', async () => {
    const { receipt } = await sold([[v.espresso, 1]]);

    for (const table of ['receipts', 'receipt_lines', 'receipt_taxes']) {
      const mine = await inA((tx) => tx.execute(sql.raw(`select 1 from app.${table}`)));
      expect(mine.length, table).toBeGreaterThan(0);
      const theirs = await asB(() =>
        withTenantTx(userDb, (tx) => tx.execute(sql.raw(`select 1 from app.${table}`))),
      );
      expect(theirs.length, table).toBe(0);
    }
    const viaService = await asB(() =>
      withTenantTx(userDb, (tx) => findReceiptById(tx, v.cafe, receipt.id)),
    );
    expect(viaService).toBeNull();
  });

  it('lets the application change a receipt’s fiscal record and nothing else', async () => {
    const { receipt } = await sold([[v.espresso, 1]]);
    const denied = { code: '42501' };

    for (const assignment of [
      'total = total',
      'number = number + 1',
      'issued_at = now()',
      'operator_oib = operator_oib',
      'payment_method = payment_method',
      'transaction_id = transaction_id',
    ]) {
      await expect(
        inA((tx) => tx.execute(sql.raw(`update app.receipts set ${assignment}`))),
        assignment,
      ).rejects.toMatchObject(denied);
    }
    await expect(
      inA((tx) => tx.execute(sql`update app.receipt_lines set quantity = quantity`)),
    ).rejects.toMatchObject(denied);
    await expect(
      inA((tx) => tx.execute(sql`update app.receipt_taxes set vat = vat`)),
    ).rejects.toMatchObject(denied);
    for (const table of ['receipts', 'receipt_lines', 'receipt_taxes']) {
      await expect(
        inA((tx) => tx.execute(sql.raw(`delete from app.${table}`))),
        table,
      ).rejects.toMatchObject(denied);
    }

    // The fiscal columns are the exception, which fiscalization relies on.
    await inA((tx) =>
      tx.execute(sql`update app.receipts set fiscal_attempts = 7 where id = ${receipt.id}`),
    );
    const read = await inA((tx) => findReceiptById(tx, v.cafe, receipt.id));
    expect(read?.receipt.fiscalAttempts).toBe(7);
  });

  it('holds the arithmetic and the fiscal record together, whoever writes', async () => {
    const first = await sold([[v.espresso, 1]]);
    const second = await sold([[v.beer, 1]]);
    // As the superuser, around the grants: the constraints still stand.
    const breaks = (statement: string) => superuserDb.execute(sql.raw(statement));
    const one = `where id = '${first.receipt.id}'`;

    await expect(breaks(`update app.receipts set total = total + 1 ${one}`)).rejects.toMatchObject({
      constraint_name: 'receipts_totals_add_up_check',
    });
    await expect(
      breaks(
        `update app.receipts set total = 0, total_net = 0, total_vat = 0, total_consumption_tax = 0 ${one}`,
      ),
    ).rejects.toMatchObject({ constraint_name: 'receipts_total_sign_check' });
    await expect(breaks(`update app.receipts set number = 0 ${one}`)).rejects.toMatchObject({
      constraint_name: 'receipts_number_check',
    });
    await expect(
      breaks(`update app.receipts set number = ${second.receipt.number} ${one}`),
    ).rejects.toMatchObject({ constraint_name: 'receipts_register_year_number_unique' });
    await expect(
      breaks(
        `update app.receipts set client_request_id = '${second.receipt.clientRequestId}' ${one}`,
      ),
    ).rejects.toMatchObject({ constraint_name: 'receipts_unit_client_request_unique' });
    await expect(
      breaks(`update app.receipts set transaction_id = '${second.receipt.transactionId}' ${one}`),
    ).rejects.toMatchObject({ constraint_name: 'receipts_transaction_unique' });
    await expect(
      breaks(`update app.receipts set payment_method = 'voucher' ${one}`),
    ).rejects.toMatchObject({
      constraint_name: 'receipts_payment_method_check',
    });
    await expect(
      breaks(`update app.receipts set fiscal_mode = 'production' ${one}`),
    ).rejects.toMatchObject({
      constraint_name: 'receipts_fiscal_mode_check',
    });
    // Fiscalized without a JIR, and pending with one.
    await expect(breaks(`update app.receipts set jir = null ${one}`)).rejects.toMatchObject({
      constraint_name: 'receipts_fiscal_consistency_check',
    });
    await expect(
      breaks(`update app.receipts set fiscal_status = 'pending' ${one}`),
    ).rejects.toMatchObject({ constraint_name: 'receipts_fiscal_consistency_check' });
    await expect(breaks(`update app.receipts set zki = 'not-a-zki' ${one}`)).rejects.toMatchObject({
      constraint_name: 'receipts_zki_format_check',
    });

    const ofFirst = `where receipt_id = '${first.receipt.id}'`;
    await expect(
      breaks(`update app.receipt_lines set line_total = line_total + 1 ${ofFirst}`),
    ).rejects.toMatchObject({ constraint_name: 'receipt_lines_line_total_check' });
    await expect(
      breaks(`update app.receipt_lines set quantity = 0, line_total = 0 ${ofFirst}`),
    ).rejects.toMatchObject({
      constraint_name: 'receipt_lines_quantity_check',
    });
    await expect(
      breaks(`update app.receipt_taxes set net = net + 1 ${ofFirst}`),
    ).rejects.toMatchObject({
      constraint_name: 'receipt_taxes_parts_add_up_check',
    });
  });

  it('ties a receipt to a till register of its own unit and to a ledger entry of its own company', async () => {
    const { receipt } = await sold([[v.espresso, 1]]);
    const restaurant = await secondUnit();
    const breaks = (statement: string) => superuserDb.execute(sql.raw(statement));

    await expect(
      breaks(
        `update app.receipts set till_register_id = '${restaurant.registerId}' where id = '${receipt.id}'`,
      ),
    ).rejects.toMatchObject({ constraint_name: 'receipts_till_register_fk' });
    await expect(
      breaks(`update app.receipts set transaction_id = '${UNKNOWN_ID}' where id = '${receipt.id}'`),
    ).rejects.toMatchObject({ constraint_name: 'receipts_transaction_in_legal_entity_fk' });
  });
});
