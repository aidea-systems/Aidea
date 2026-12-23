import { randomUUID } from 'node:crypto';
import { type Money, type ReceiptId, isOk, money, parseOib } from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import type {
  IssueDocumentInTxInput,
  IssueDocumentLineInput,
  ReceiptBuyer,
  ReceiptIssuing,
} from '@bi/till-api';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BUSINESS_CASH_LIMIT,
  type FiscalizationPort,
  type FiscalizationRequest,
  RECEIPT_BUYER_ADDRESS_MAX_LENGTH,
  RECEIPT_BUYER_NAME_MAX_LENGTH,
  type TillDeps,
  createReceiptIssuing,
  findReceiptById,
  issueReceipt,
  listReceipts,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import { cleanupTillTestData, ensureTestTenants } from './helpers/test-tenants.js';
import {
  OIB_OTHER_COMPANY,
  type TestClock,
  type Venue,
  asA,
  testClock,
  tillDeps,
  venue,
} from './helpers/venue.js';

/**
 * A receipt in a business's name (docs/modules/till.md, "A receipt with
 * a buyer"; ADR 0022, section of that name): the buyer is stored on the
 * receipt, its OIB goes to the tax authority, cash above what one
 * business may pay another is refused, and a cancellation carries the
 * same buyer. Against the real database, through `ReceiptIssuing`.
 */

let userDb: Database;
let serviceDb: Database;
let superuserDb: Database;
let clock: TestClock;
let deps: TillDeps;
let v: Venue;
let seen: FiscalizationRequest[];
let issuing: ReceiptIssuing;

const buyerOib = parseOib(OIB_OTHER_COMPANY);
if (!isOk(buyerOib)) throw new Error('fixture: the buyer’s OIB does not parse');
/** The company a receipt is made out to. Invented, like its OIB's owner. */
const company: ReceiptBuyer = {
  name: 'Gradnja Osijek d.o.o.',
  address: 'Vukovarska 12, 31000 Osijek',
  oib: buyerOib.value,
};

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

/** One line of accommodation at the price given, 13 % VAT in it. */
const stay = (cents: bigint): IssueDocumentLineInput => ({
  kind: 'sale',
  description: 'Noćenje, Standard Double',
  groupName: 'Smještaj',
  quantity: 1,
  unitPrice: eur(cents),
  taxClassId: v.foodTax,
});

const bill = (
  cents: bigint,
  overrides: Partial<IssueDocumentInTxInput> = {},
): IssueDocumentInTxInput => ({
  businessUnitId: v.cafe,
  staffSessionToken: v.token,
  tillRegisterId: v.register.id,
  paymentMethod: 'card',
  clientRequestId: randomUUID(),
  sourceModule: 'accommodation',
  sourceId: randomUUID(),
  lines: [stay(cents)],
  ...overrides,
});
const issue = (input: IssueDocumentInTxInput) => inA((tx) => issuing.issueDocumentInTx(tx, input));
async function issued(input: IssueDocumentInTxInput) {
  const result = await issue(input);
  if (!isOk(result)) throw new Error(`not issued: ${JSON.stringify(result.error.kind)}`);
  return result.value;
}
const receiptOf = async (id: ReceiptId) => {
  const found = await inA((tx) => findReceiptById(tx, v.cafe, id));
  if (found === null) throw new Error(`receipt ${id} is not there`);
  return found.receipt;
};
const cancel = (receiptId: ReceiptId) =>
  inA((tx) =>
    issuing.cancelDocumentInTx(tx, {
      businessUnitId: v.cafe,
      staffSessionToken: v.token,
      sourceModule: 'accommodation',
      receiptId,
      reason: 'Pogrešan kupac',
      clientRequestId: randomUUID(),
    }),
  );
const numbersIssued = async () => {
  const page = await inA((tx) => listReceipts(tx, v.cafe, {}, null, 50));
  return page.receipts.map((r) => r.number).sort((a, b) => a - b);
};

describe('a receipt in a business’s name', () => {
  it('carries the buyer as given, and its OIB goes to the tax authority with it', async () => {
    const done = await issued(bill(23600n, { buyer: company }));

    expect((await receiptOf(done.receiptId)).buyer).toEqual(company);

    const after = await asA(() => issuing.fiscalizeAfterCommit(userDb, v.cafe, done.receiptId));
    expect(after.fault).toBeNull();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ receiptId: done.receiptId, recipientOib: company.oib });
  });

  it('is the only kind that names one: a document without a buyer and a sale over the counter have none', async () => {
    const document = await issued(bill(23600n));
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

    expect((await receiptOf(document.receiptId)).buyer).toBeNull();
    expect(sale.value.receipt.buyer).toBeNull();
    // The sale was fiscalized on its way out; the document's receipt is asked for here.
    await asA(() => issuing.fiscalizeAfterCommit(userDb, v.cafe, document.receiptId));
    expect(seen.map((request) => request.recipientOib)).toEqual([null, null]);
  });

  it('gives a repeated request the receipt it got, buyer and all', async () => {
    const input = bill(23600n, { buyer: company });
    const first = await issued(input);
    const second = await issued(input);
    expect(second).toMatchObject({ repeated: true, receiptId: first.receiptId });
    expect(await numbersIssued()).toEqual([1]);
  });

  it('throws on a buyer only a bug in the calling module can send', async () => {
    const broken = (buyer: ReceiptBuyer) => issue(bill(23600n, { buyer }));
    await expect(broken({ ...company, name: '' })).rejects.toThrow(/buyer is malformed/);
    await expect(broken({ ...company, name: ' Gradnja ' })).rejects.toThrow(/buyer is malformed/);
    await expect(broken({ ...company, address: '' })).rejects.toThrow(/buyer is malformed/);
    await expect(
      broken({ ...company, name: 'x'.repeat(RECEIPT_BUYER_NAME_MAX_LENGTH + 1) }),
    ).rejects.toThrow(/buyer is malformed/);
    await expect(
      broken({ ...company, address: 'x'.repeat(RECEIPT_BUYER_ADDRESS_MAX_LENGTH + 1) }),
    ).rejects.toThrow(/buyer is malformed/);
    // What it throws never repeats the buyer.
    await expect(broken({ ...company, name: ' Gradnja ' })).rejects.not.toThrow(/Gradnja/);
    expect(await numbersIssued()).toEqual([]);
  });
});

describe('cash from one business to another', () => {
  it('is refused above 700.00 EUR for one receipt, with nothing written and no number used', async () => {
    const result = await issue(bill(70001n, { paymentMethod: 'cash', buyer: company }));
    expect(result).toEqual({
      kind: 'err',
      error: { kind: 'BusinessCashLimitExceeded', limit: BUSINESS_CASH_LIMIT, total: eur(70001n) },
    });
    expect(await numbersIssued()).toEqual([]);

    // The next receipt takes the number the refused one would have had.
    const next = await issued(bill(23600n, { buyer: company }));
    expect(next.number).toBe('1/POSL1/1');
  });

  it('is allowed up to exactly 700.00 EUR, and counts what is passed through as well', async () => {
    const atTheLimit = await issued(bill(70000n, { paymentMethod: 'cash', buyer: company }));
    expect((await receiptOf(atTheLimit.receiptId)).total).toEqual(eur(70000n));

    // 699.00 of accommodation and 1.33 of tourist tax are 700.33 in cash.
    const withTax = await issue(
      bill(69900n, {
        paymentMethod: 'cash',
        buyer: company,
        lines: [
          stay(69900n),
          {
            kind: 'pass_through',
            description: 'Turistička pristojba',
            quantity: 1,
            unitAmount: eur(133n),
            accountId: v.accounts.vat,
          },
        ],
      }),
    );
    expect(withTax).toMatchObject({
      kind: 'err',
      error: { kind: 'BusinessCashLimitExceeded', total: eur(70033n) },
    });
  });

  it('limits neither a card nor a receipt that names no buyer', async () => {
    const byCard = await issued(bill(250000n, { paymentMethod: 'card', buyer: company }));
    const toNobody = await issued(bill(250000n, { paymentMethod: 'cash' }));
    expect((await receiptOf(byCard.receiptId)).buyer).toEqual(company);
    expect((await receiptOf(toNobody.receiptId)).buyer).toBeNull();
  });
});

describe('cancelling a receipt that names a buyer', () => {
  it('issues a cancellation with the same buyer, sent with the same OIB', async () => {
    const done = await issued(bill(23600n, { buyer: company }));
    const cancelled = await cancel(done.receiptId);
    if (!isOk(cancelled)) throw new Error(`not cancelled: ${cancelled.error.kind}`);

    const cancellation = await receiptOf(cancelled.value.receiptId);
    expect(cancellation).toMatchObject({ kind: 'cancellation', total: eur(-23600n) });
    expect(cancellation.buyer).toEqual(company);

    await asA(() => issuing.fiscalizeAfterCommit(userDb, v.cafe, cancelled.value.receiptId));
    expect(seen.at(-1)).toMatchObject({
      receiptId: cancelled.value.receiptId,
      recipientOib: company.oib,
    });
  });

  it('takes back cash at the limit: the limit is for what is paid, not for what is returned', async () => {
    const done = await issued(bill(70000n, { paymentMethod: 'cash', buyer: company }));
    const cancelled = await cancel(done.receiptId);
    expect(isOk(cancelled)).toBe(true);
  });
});

describe('what the database itself keeps of a buyer', () => {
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
  /**
   * A second row made from a receipt's own, with the buyer given and
   * whatever else is asked. A row check and a BEFORE INSERT trigger are
   * asked before any unique index, so the copy gets as far as what is
   * wrong with its buyer and no further.
   */
  const copyOf = (
    receiptId: ReceiptId,
    buyer: { name: string | null; address: string | null; oib: string | null },
    as: { kind: 'sale' } | { kind: 'cancellation'; cancels: ReceiptId } = { kind: 'sale' },
  ) =>
    raw(sql`
      insert into app.receipts
        (tenant_id, business_unit_id, legal_entity_id, till_register_id, cash_register_id,
         premises_code, register_code, number_year, number, issued_at, business_date,
         staff_member_id, operator_name, operator_oib, payment_method, currency,
         total, total_net, total_vat, total_consumption_tax, total_pass_through,
         client_request_id, transaction_id, fiscal_mode, shift_id, source_module, source_id,
         kind, cancels_receipt_id, cancellation_reason,
         buyer_name, buyer_address, buyer_oib)
      select tenant_id, business_unit_id, legal_entity_id, till_register_id, cash_register_id,
         premises_code, register_code, number_year, number + 100, issued_at, business_date,
         staff_member_id, operator_name, operator_oib, payment_method, currency,
         ${as.kind === 'sale' ? sql`total, total_net, total_vat, total_consumption_tax, total_pass_through` : sql`-total, -total_net, -total_vat, -total_consumption_tax, -total_pass_through`},
         gen_random_uuid(), transaction_id, fiscal_mode, shift_id,
         ${as.kind === 'sale' ? sql`source_module, gen_random_uuid()` : sql`null, null`},
         ${as.kind},
         ${as.kind === 'sale' ? sql`null, null` : sql`${as.cancels}, 'Proba'`},
         ${buyer.name}, ${buyer.address}, ${buyer.oib}
      from app.receipts where id = ${receiptId}`);
  const whole = { name: company.name, address: company.address, oib: String(company.oib) };

  it('wants all three of a buyer or none, trimmed, with an OIB of eleven digits', async () => {
    const receipt = await issued(bill(23600n));

    expect(await constraintOf(copyOf(receipt.receiptId, { ...whole, address: null }))).toBe(
      'receipts_buyer_consistency_check',
    );
    expect(await constraintOf(copyOf(receipt.receiptId, { ...whole, oib: null }))).toBe(
      'receipts_buyer_consistency_check',
    );
    expect(
      await constraintOf(copyOf(receipt.receiptId, { name: null, address: null, oib: whole.oib })),
    ).toBe('receipts_buyer_consistency_check');
    expect(await constraintOf(copyOf(receipt.receiptId, { ...whole, name: ' Gradnja' }))).toBe(
      'receipts_buyer_name_check',
    );
    expect(await constraintOf(copyOf(receipt.receiptId, { ...whole, name: '' }))).toBe(
      'receipts_buyer_name_check',
    );
    expect(
      await constraintOf(copyOf(receipt.receiptId, { ...whole, address: 'x'.repeat(301) })),
    ).toBe('receipts_buyer_address_check');
    expect(await constraintOf(copyOf(receipt.receiptId, { ...whole, oib: '1234567890' }))).toBe(
      'receipts_buyer_oib_format_check',
    );
    expect(await constraintOf(copyOf(receipt.receiptId, { ...whole, oib: 'HR123456789' }))).toBe(
      'receipts_buyer_oib_format_check',
    );
  });

  it('lets nobody change, add or remove a receipt’s buyer afterwards', async () => {
    const named = await issued(bill(23600n, { buyer: company }));
    const unnamed = await issued(bill(23600n));
    expect(
      await constraintOf(
        raw(sql`update app.receipts set buyer_name = 'Drugi d.o.o.' where id = ${named.receiptId}`),
      ),
    ).toBe('42501');
    expect(
      await constraintOf(
        raw(sql`
          update app.receipts set buyer_name = null, buyer_address = null, buyer_oib = null
          where id = ${named.receiptId}`),
      ),
    ).toBe('42501');
    expect(
      await constraintOf(
        raw(sql`
          update app.receipts
          set buyer_name = ${whole.name}, buyer_address = ${whole.address}, buyer_oib = ${whole.oib}
          where id = ${unnamed.receiptId}`),
      ),
    ).toBe('42501');
    expect((await receiptOf(named.receiptId)).buyer).toEqual(company);
  });

  it('refuses a cancellation whose buyer is not the cancelled receipt’s own', async () => {
    const named = await issued(bill(23600n, { buyer: company }));
    const unnamed = await issued(bill(23600n));
    const nobody = { name: null, address: null, oib: null };
    const cancelling = (id: ReceiptId) => ({ kind: 'cancellation' as const, cancels: id });

    // Without the buyer of a receipt that has one.
    expect(await constraintOf(copyOf(named.receiptId, nobody, cancelling(named.receiptId)))).toBe(
      'receipts_cancellation_buyer_check',
    );
    // With another name, although the OIB is the same.
    expect(
      await constraintOf(
        copyOf(
          named.receiptId,
          { ...whole, name: 'Gradnja Osijek j.d.o.o.' },
          cancelling(named.receiptId),
        ),
      ),
    ).toBe('receipts_cancellation_buyer_check');
    // With a buyer, of a receipt that has none.
    expect(
      await constraintOf(copyOf(unnamed.receiptId, whole, cancelling(unnamed.receiptId))),
    ).toBe('receipts_cancellation_buyer_check');
  });
});
