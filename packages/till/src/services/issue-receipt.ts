import {
  type ArticleId,
  type BusinessUnitId,
  type Currency,
  type PeriodId,
  type Result,
  type TaxClassId,
  type TillRegisterId,
  err,
  getCurrentTenantContext,
  isOk,
  isPositive,
  isValidUuid,
  isZero,
  ok,
} from '@bi/core';
import type { Database, TenantTx } from '@bi/db';
import type {
  PostTransactionError,
  PostTransactionLegInput,
  TaxClassSummary,
} from '@bi/financial-api';
import { type PricedLine, computeReceiptAmounts } from '../domain/receipt-amounts.js';
import {
  type PaymentMethod,
  RECEIPT_LINE_QUANTITY_MAX,
  type ReceiptLine,
  formatReceiptNumber,
} from '../domain/receipt.js';
import {
  findReceiptByClientRequestId,
  findReceiptById,
  insertReceipt,
  lockReceiptNumbering,
  newReceiptId,
} from '../infrastructure/repositories/receipt-repository.js';
import { findTillSettings } from '../infrastructure/repositories/till-settings-repository.js';
import { TILL_MODULE_KEY } from '../module.js';
import {
  type IssuedInTx,
  type IssuedReceipt,
  type NoOpenShiftError,
  type OperatorError,
  type RegisterError,
  commitThenFiscalize,
  requireOpenShift,
  requireOperator,
  requireUsableRegister,
  takeNextNumber,
} from './issuing-steps.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TillDeps } from './till-deps.js';

export type IssueReceiptLineInput = {
  articleId: ArticleId;
  /** A whole number of pieces, 1 to `RECEIPT_LINE_QUANTITY_MAX`. */
  quantity: number;
};

/**
 * What a client sends to ring up a sale. Articles and quantities, never
 * amounts: prices and tax rates are read on the server.
 *
 * `staffSessionToken` says who is selling (docs/modules/org.md,
 * "StaffSession"). `clientRequestId` is a UUID the client makes up for
 * this sale and sends again unchanged if it has to repeat the request.
 */
export type IssueReceiptInput = {
  businessUnitId: BusinessUnitId;
  staffSessionToken: string;
  tillRegisterId: TillRegisterId;
  paymentMethod: PaymentMethod;
  clientRequestId: string;
  lines: readonly IssueReceiptLineInput[];
};

/**
 * Why a sale was refused. `lineNumber` is the line's position in the
 * input, counted from 1.
 *
 *   - `StaffSessionNotValid` covers every way of not being logged in at
 *     this venue alike; `org` does not say which.
 *   - `ArticleNotFound` also covers an article of another business unit.
 *   - `AccountingPeriodClosed` cannot happen in normal use: a Period
 *     cannot be closed until two days after it ends.
 *   - `LedgerRefused` means the till's setup no longer fits the ledger,
 *     for example an account of the settings was deactivated since.
 *   - `NoOpenShift`: nobody has opened a shift on the register, or the
 *     last one was closed.
 */
export type IssueReceiptError =
  | OperatorError
  | BusinessUnitGateError
  | { kind: 'TillNotSetUp'; businessUnitId: BusinessUnitId }
  | RegisterError
  | { kind: 'NoLines' }
  | { kind: 'InvalidQuantity'; lineNumber: number }
  | { kind: 'ArticleNotFound'; lineNumber: number; articleId: ArticleId }
  | { kind: 'ArticleInactive'; lineNumber: number; articleId: ArticleId }
  | {
      kind: 'ArticleCurrencyMismatch';
      lineNumber: number;
      articleId: ArticleId;
      articleCurrency: Currency;
      registerCurrency: Currency;
    }
  | { kind: 'TaxClassInactive'; lineNumber: number; articleId: ArticleId; taxClassId: TaxClassId }
  | { kind: 'ZeroTotal' }
  | NoOpenShiftError
  | { kind: 'AccountingPeriodClosed'; businessDate: Date; periodId: PeriodId }
  | { kind: 'LedgerRefused'; error: PostTransactionError };

/**
 * Ring up a sale: steps 1 to 10 of "Issuing a receipt" in
 * docs/modules/till.md, in one database transaction. Either the
 * receipt, its number and its ledger entry all exist afterwards, or
 * none of them does.
 */
async function issueInTx(
  tx: TenantTx,
  deps: Omit<TillDeps, 'accounts' | 'legalEntities'>,
  input: IssueReceiptInput,
): Promise<Result<IssuedInTx, IssueReceiptError>> {
  const ctx = getCurrentTenantContext();
  const { businessUnitId, clientRequestId } = input;

  // 1. Who.
  const operator = await requireOperator(tx, deps, businessUnitId, input.staffSessionToken);
  if (!isOk(operator)) return err(operator.error);

  // 2. Repeat. The same request sent again gets the receipt it got.
  const existing = await findReceiptByClientRequestId(tx, businessUnitId, clientRequestId);
  if (existing !== null) {
    return ok({ details: existing, repeated: true });
  }

  // 3. Where.
  const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
  if (!isOk(gate)) return err(gate.error);
  const unit = gate.value;

  const settings = await findTillSettings(tx, unit.id);
  if (settings === null) {
    return err({ kind: 'TillNotSetUp', businessUnitId: unit.id });
  }

  const usable = await requireUsableRegister(tx, deps, unit.id, input.tillRegisterId, {
    linkedAccount: 'required',
  });
  if (!isOk(usable)) return err(usable.error);
  const { tillRegister, cashRegister } = usable.value;
  const cashAccountId = cashRegister.linkedAccountId;
  if (cashAccountId === null) {
    throw new Error('issueReceipt: a usable register for a sale has a linked account');
  }
  const currency = cashRegister.currency;

  // 4. What.
  if (input.lines.length === 0) {
    return err({ kind: 'NoLines' });
  }
  for (const [index, line] of input.lines.entries()) {
    const q = line.quantity;
    if (!Number.isInteger(q) || q < 1 || q > RECEIPT_LINE_QUANTITY_MAX) {
      return err({ kind: 'InvalidQuantity', lineNumber: index + 1 });
    }
  }

  const articleIds = [...new Set(input.lines.map((line) => line.articleId))];
  const articles = new Map(
    (await deps.articles.findArticles(tx, unit.id, articleIds)).map((a) => [a.id, a]),
  );
  const taxClasses = new Map<TaxClassId, TaxClassSummary>();

  const priced: PricedLine[] = [];
  const copied: Omit<ReceiptLine, 'lineTotal'>[] = [];
  for (const [index, line] of input.lines.entries()) {
    const lineNumber = index + 1;
    const articleId = line.articleId;
    const article = articles.get(articleId);
    if (article === undefined) {
      return err({ kind: 'ArticleNotFound', lineNumber, articleId });
    }
    if (!article.isActive) {
      return err({ kind: 'ArticleInactive', lineNumber, articleId });
    }
    if (article.price.currency !== currency) {
      return err({
        kind: 'ArticleCurrencyMismatch',
        lineNumber,
        articleId,
        articleCurrency: article.price.currency,
        registerCurrency: currency,
      });
    }

    let taxClass = taxClasses.get(article.taxClassId);
    if (taxClass === undefined) {
      const found = await deps.taxClasses.findTaxClass(tx, article.taxClassId);
      if (found === null) {
        // articles_tax_class_in_legal_entity_fk says it exists.
        throw new Error(`issueReceipt: tax class of article ${articleId} is missing`);
      }
      taxClasses.set(found.id, found);
      taxClass = found;
    }
    if (!taxClass.isActive) {
      return err({ kind: 'TaxClassInactive', lineNumber, articleId, taxClassId: taxClass.id });
    }

    priced.push({
      unitPrice: article.price,
      quantity: line.quantity,
      vatRateBp: taxClass.vatRateBp,
      consumptionTaxRateBp: taxClass.consumptionTaxRateBp,
    });
    copied.push({
      lineNumber,
      articleId,
      articleName: article.name,
      articleGroupName: article.articleGroupName,
      quantity: line.quantity,
      unitPrice: article.price,
      taxClassId: taxClass.id,
      vatRateBp: taxClass.vatRateBp,
      consumptionTaxRateBp: taxClass.consumptionTaxRateBp,
    });
  }

  // 5. Amounts.
  const amounts = computeReceiptAmounts(currency, priced);
  if (isZero(amounts.total)) {
    return err({ kind: 'ZeroTotal' });
  }
  const lines: ReceiptLine[] = copied.map((line, index) => {
    const lineTotal = amounts.lineTotals[index];
    if (lineTotal === undefined) throw new Error('issueReceipt: line without a total');
    return { ...line, lineTotal };
  });

  // 6. Lock. Everything above happened before it, so a sale holds the
  // register's numbering only for what follows.
  await lockReceiptNumbering(tx, cashRegister.id);

  // A copy of this request may have been issued while this one waited.
  const issuedMeanwhile = await findReceiptByClientRequestId(tx, businessUnitId, clientRequestId);
  if (issuedMeanwhile !== null) {
    return ok({ details: issuedMeanwhile, repeated: true });
  }

  // The shift the receipt belongs to. Asked under the lock, which a
  // closing takes too: a shift open here cannot be closed under us.
  const shift = await requireOpenShift(tx, tillRegister);
  if (!isOk(shift)) return err(shift.error);

  // 7. Time and 8. number, under the lock.
  const { issuedAt, businessDate, numberYear, number } = await takeNextNumber(
    tx,
    deps,
    unit,
    tillRegister,
  );

  // 9. Post. Before the receipt row, because the row must name the
  // entry; in one transaction the order makes no difference to what
  // exists afterwards. The id is needed first: the entry names the
  // receipt as its cause.
  const receiptId = await newReceiptId(tx);
  const tags = {
    'org.unit_id': unit.id,
    'till.receipt_id': receiptId,
    'till.payment_method': input.paymentMethod,
  };
  const legs: PostTransactionLegInput[] = [
    input.paymentMethod === 'cash'
      ? {
          accountId: cashAccountId,
          direction: 'debit',
          amount: amounts.total,
          cashRegisterId: cashRegister.id,
          tags,
        }
      : {
          accountId: settings.cardReceivablesAccountId,
          direction: 'debit',
          amount: amounts.total,
          tags,
        },
  ];
  // A zero amount has no leg.
  const credits = [
    [settings.revenueAccountId, amounts.totalNet],
    [settings.vatAccountId, amounts.totalVat],
    [settings.consumptionTaxAccountId, amounts.totalConsumptionTax],
  ] as const;
  for (const [accountId, amount] of credits) {
    if (isPositive(amount)) {
      legs.push({ accountId, direction: 'credit', amount, tags });
    }
  }

  const printedNumber = formatReceiptNumber({
    number,
    premisesCode: cashRegister.premisesCode,
    registerCode: cashRegister.code,
  });
  const posted = await deps.ledger.postTransaction(tx, {
    legalEntityId: unit.legalEntityId,
    effectiveDate: businessDate,
    description: `Receipt ${printedNumber}`,
    sourceKind: 'module_document',
    sourceModule: TILL_MODULE_KEY,
    sourceId: receiptId,
    legs,
  });
  if (!isOk(posted)) {
    // Nothing was written, by the ledger's contract, and nothing by us:
    // the number above was only read. Returning here uses no number.
    const refusal = posted.error;
    if (refusal.kind === 'PeriodNotOpen') {
      return err({ kind: 'AccountingPeriodClosed', businessDate, periodId: refusal.periodId });
    }
    if (refusal.kind === 'SourceDocumentAlreadyPosted') {
      throw new Error(`issueReceipt: new receipt ${receiptId} already has a ledger entry`);
    }
    return err({ kind: 'LedgerRefused', error: refusal });
  }

  // 10. Store.
  await insertReceipt(tx, {
    id: receiptId,
    tenantId: ctx.tenantId,
    businessUnitId: unit.id,
    legalEntityId: unit.legalEntityId,
    tillRegisterId: tillRegister.id,
    cashRegisterId: cashRegister.id,
    premisesCode: cashRegister.premisesCode,
    registerCode: cashRegister.code,
    numberYear,
    number,
    issuedAt,
    businessDate,
    staffMemberId: operator.value.staffMemberId,
    operatorName: operator.value.name,
    operatorOib: operator.value.oib,
    paymentMethod: input.paymentMethod,
    currency,
    total: amounts.total.amount,
    totalNet: amounts.totalNet.amount,
    totalVat: amounts.totalVat.amount,
    totalConsumptionTax: amounts.totalConsumptionTax.amount,
    clientRequestId,
    transactionId: posted.value.id,
    kind: 'sale',
    cancelsReceiptId: null,
    cancellationReason: null,
    shiftId: shift.value.id,
    fiscalMode: deps.fiscalization.mode,
    lines,
    taxes: amounts.taxes,
  });

  const details = await findReceiptById(tx, unit.id, receiptId);
  if (details === null) {
    throw new Error(`issueReceipt: receipt ${receiptId} disappeared mid-transaction`);
  }
  return ok({ details, repeated: false });
}

/**
 * Ring up a sale and issue its receipt. Sole sanctioned entry point for
 * creating sale receipts (a cancellation comes from `cancelReceipt`).
 * The rules are docs/modules/till.md, "Issuing a receipt", and
 * ADR 0022.
 *
 * What it guarantees:
 *
 *   - **One transaction.** The receipt, its lines and tax lines, its
 *     number and its ledger entry are stored together or not at all. An
 *     `err` result means nothing was written and no number was used.
 *   - **No gaps.** The number is one more than the register's last in
 *     the calendar year of the issue time (in the unit's time zone), or
 *     the year's first number; taken under the register's numbering
 *     lock.
 *   - **Safe to repeat.** A request with a `clientRequestId` the unit
 *     has seen returns the receipt issued for it, with `repeated: true`,
 *     and does nothing else. It does not compare the two requests.
 *   - **Server-side amounts.** Prices and tax rates are read here and
 *     copied onto the receipt; tax is split once per pair of rates.
 *   - **Fiscalization never stops a sale.** It runs after the commit.
 *     Whatever happens there, this returns `ok` with the receipt as it
 *     then is: `fiscalized`, or `pending` with the reason.
 *
 * `clientRequestId` must be a UUID; the HTTP layer validates it, and
 * anything else here is a programming error and throws.
 *
 * Tenant context required.
 */
export async function issueReceipt(
  db: Database,
  deps: Omit<TillDeps, 'accounts'>,
  input: IssueReceiptInput,
): Promise<Result<IssuedReceipt, IssueReceiptError>> {
  if (!isValidUuid(input.clientRequestId)) {
    throw new Error('issueReceipt: clientRequestId must be a UUID');
  }
  return commitThenFiscalize(db, deps, input.businessUnitId, (tx) => issueInTx(tx, deps, input));
}
