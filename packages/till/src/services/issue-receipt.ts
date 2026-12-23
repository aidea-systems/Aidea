import {
  type AccountId,
  type BusinessUnitId,
  type Currency,
  type Money,
  type PeriodId,
  type ReceiptId,
  type Result,
  type TaxClassId,
  type TillRegisterId,
  err,
  getCurrentTenantContext,
  isOk,
  isPositive,
  isValidUuid,
  isZero,
  multiply,
  ok,
} from '@bi/core';
import type { Database, TenantTx } from '@bi/db';
import type {
  CashRegisterSummary,
  PostTransactionError,
  PostTransactionLegInput,
  TaxClassSummary,
} from '@bi/financial-api';
import type { BusinessUnitSummary } from '@bi/org-api';
import type {
  BusinessUnitGateError,
  IssueReceiptError,
  IssueReceiptLineInput,
  NoOpenShiftError,
  OperatorError,
  ReceiptBuyer,
  RegisterError,
} from '@bi/till-api';
import { cashOverBusinessLimit } from '../domain/business-cash-limit.js';
import { sumOf } from '../domain/money-sum.js';
import { type PricedLine, computeReceiptAmounts } from '../domain/receipt-amounts.js';
import {
  type PaymentMethod,
  RECEIPT_LINE_QUANTITY_MAX,
  type ReceiptLine,
  type ReceiptWithDetails,
  formatReceiptNumber,
  isPassThroughLine,
} from '../domain/receipt.js';
import type { TillRegister } from '../domain/till-register.js';
import type { TillSettings } from '../domain/till-settings.js';
import {
  findReceiptByClientRequestId,
  findReceiptById,
  findReceiptIdBySource,
  insertReceipt,
  lockReceiptNumbering,
  newReceiptId,
} from '../infrastructure/repositories/receipt-repository.js';
import { findTillSettings } from '../infrastructure/repositories/till-settings-repository.js';
import { TILL_MODULE_KEY } from '../module.js';
import {
  type IssuedInTx,
  type IssuedReceipt,
  type Operator,
  commitThenFiscalize,
  requireOpenShift,
  requireOperator,
  requireUsableRegister,
  takeNextNumber,
} from './issuing-steps.js';
import { requireActiveBusinessUnit } from './require-active-business-unit.js';
import type { TillDeps } from './till-deps.js';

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

/** What the transactional part does with an article that is no longer on sale. */
type IssueOptions = { offSaleArticles: 'refuse' | 'charge' };

/** A line as it will stand on the receipt, before its total is worked out. */
export type LineToIssue = Omit<ReceiptLine, 'lineTotal'>;

/** What steps 1 to 3 settle: who sells, where, and into which accounts. */
export type OpenedSale = {
  readonly operator: Operator;
  readonly unit: BusinessUnitSummary;
  readonly settings: TillSettings;
  readonly tillRegister: TillRegister;
  readonly cashRegister: CashRegisterSummary;
  readonly cashAccountId: AccountId;
  readonly currency: Currency;
};

/** Why a sale cannot begin. Each is one of `IssueReceiptError`. */
export type OpenSaleError =
  | OperatorError
  | BusinessUnitGateError
  | { kind: 'TillNotSetUp'; businessUnitId: BusinessUnitId }
  | RegisterError;

/**
 * Steps 1 to 3 of "Issuing a receipt" in docs/modules/till.md: who, the
 * repeat check, where. The same for a sale over the counter and for a
 * receipt issued for another module's document.
 *
 * `repeat` carries the receipt a request with this client request id
 * already got; nothing more is to be done.
 */
export async function openSale(
  tx: TenantTx,
  deps: Pick<TillDeps, 'clock' | 'staffSessions' | 'businessUnits' | 'cashRegisters'>,
  input: {
    businessUnitId: BusinessUnitId;
    staffSessionToken: string;
    tillRegisterId: TillRegisterId;
    clientRequestId: string;
  },
): Promise<
  Result<
    { kind: 'repeat'; details: ReceiptWithDetails } | { kind: 'open'; sale: OpenedSale },
    OpenSaleError
  >
> {
  if (!isValidUuid(input.clientRequestId)) {
    throw new Error('issueReceipt: clientRequestId must be a UUID');
  }
  const { businessUnitId, clientRequestId } = input;

  // 1. Who.
  const operator = await requireOperator(tx, deps, businessUnitId, input.staffSessionToken);
  if (!isOk(operator)) return err(operator.error);

  // 2. Repeat. The same request sent again gets the receipt it got.
  const existing = await findReceiptByClientRequestId(tx, businessUnitId, clientRequestId);
  if (existing !== null) {
    return ok({ kind: 'repeat', details: existing });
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
  return ok({
    kind: 'open',
    sale: {
      operator: operator.value,
      unit,
      settings,
      tillRegister,
      cashRegister,
      cashAccountId,
      currency: cashRegister.currency,
    },
  });
}

/** Why a sale that has begun is not issued. Each is one of `IssueReceiptError`. */
export type CompleteSaleError =
  | { kind: 'ZeroTotal' }
  | { kind: 'BusinessCashLimitExceeded'; limit: Money; total: Money }
  | NoOpenShiftError
  | { kind: 'AccountingPeriodClosed'; businessDate: Date; periodId: PeriodId }
  | { kind: 'LedgerRefused'; error: PostTransactionError }
  | { kind: 'DocumentAlreadyIssued'; receiptId: ReceiptId };

/**
 * Steps 5 to 10 of "Issuing a receipt": amounts, the numbering lock,
 * the shift, time and number, the ledger entry, the rows. The same for
 * a sale over the counter and for another module's document.
 *
 * `lines` are in the order they will stand on the receipt, every one in
 * the register's currency and with a valid quantity; the caller has
 * checked. A line with `passThroughAccountId` is a pass-through amount:
 * it is in the total, in no tax line, and its ledger credit goes to
 * that account and not to revenue.
 *
 * `source` names another module's document the receipt is for, or is
 * `null` for a sale of the till's own.
 *
 * `buyer` is the business the receipt is issued to, or `null`. With a
 * buyer, cash above what one business may pay another for one receipt
 * is refused before a number is taken (`BusinessCashLimitExceeded`).
 */
export async function completeSale(
  tx: TenantTx,
  deps: Pick<TillDeps, 'clock' | 'ledger' | 'fiscalization'>,
  sale: OpenedSale,
  input: {
    paymentMethod: PaymentMethod;
    clientRequestId: string;
    lines: readonly LineToIssue[];
    source: { module: string; id: string } | null;
    buyer: ReceiptBuyer | null;
  },
): Promise<Result<IssuedInTx, CompleteSaleError>> {
  const ctx = getCurrentTenantContext();
  const { operator, unit, settings, tillRegister, cashRegister, cashAccountId, currency } = sale;
  const { clientRequestId, source, buyer } = input;

  // 5. Amounts. Taxed lines are split by pair of rates; pass-through
  // lines are only added up, per account they are owed to.
  const taxed = input.lines.filter((line) => !isPassThroughLine(line));
  const amounts = computeReceiptAmounts(
    currency,
    taxed.map(
      (line): PricedLine => ({
        unitPrice: line.unitPrice,
        quantity: line.quantity,
        vatRateBp: line.vatRateBp,
        consumptionTaxRateBp: line.consumptionTaxRateBp,
      }),
    ),
  );
  const taxedTotals = new Map(
    taxed.map((line, index) => [line.lineNumber, amounts.lineTotals[index]]),
  );
  const owed = new Map<AccountId, Money[]>();
  const lines: ReceiptLine[] = input.lines.map((line) => {
    if (line.passThroughAccountId === null) {
      const lineTotal = taxedTotals.get(line.lineNumber);
      if (lineTotal === undefined) throw new Error('issueReceipt: line without a total');
      return { ...line, lineTotal };
    }
    const lineTotal = multiply(line.unitPrice, BigInt(line.quantity));
    owed.set(line.passThroughAccountId, [
      ...(owed.get(line.passThroughAccountId) ?? []),
      lineTotal,
    ]);
    return { ...line, lineTotal };
  });
  const passThrough = [...owed.entries()].map(
    ([accountId, parts]) => [accountId, sumOf(currency, parts)] as const,
  );
  const totalPassThrough = sumOf(
    currency,
    passThrough.map(([, amount]) => amount),
  );
  const total = sumOf(currency, [amounts.total, totalPassThrough]);
  if (isZero(total)) {
    return err({ kind: 'ZeroTotal' });
  }
  // A business may pay another only so much in cash for one receipt
  // (ADR 0022, "A receipt with a buyer"). Asked here, where the total
  // is known and nothing has been locked, numbered or written.
  if (buyer !== null) {
    const limit = cashOverBusinessLimit(total, input.paymentMethod);
    if (limit !== null) return err({ kind: 'BusinessCashLimitExceeded', limit, total });
  }

  // 6. Lock. Everything above happened before it, so a sale holds the
  // register's numbering only for what follows.
  await lockReceiptNumbering(tx, cashRegister.id);

  // A copy of this request may have been issued while this one waited.
  const issuedMeanwhile = await findReceiptByClientRequestId(tx, unit.id, clientRequestId);
  if (issuedMeanwhile !== null) {
    return ok({ details: issuedMeanwhile, repeated: true });
  }
  // A document has one receipt.
  if (source !== null) {
    const issued = await findReceiptIdBySource(tx, source.module, source.id);
    if (issued !== null) return err({ kind: 'DocumentAlreadyIssued', receiptId: issued });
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
          amount: total,
          cashRegisterId: cashRegister.id,
          tags,
        }
      : {
          accountId: settings.cardReceivablesAccountId,
          direction: 'debit',
          amount: total,
          tags,
        },
  ];
  // A zero amount has no leg.
  const credits = [
    [settings.revenueAccountId, amounts.totalNet],
    [settings.vatAccountId, amounts.totalVat],
    [settings.consumptionTaxAccountId, amounts.totalConsumptionTax],
    // What is owed on to someone else: never revenue, never a tax of ours.
    ...passThrough,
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
    staffMemberId: operator.staffMemberId,
    operatorName: operator.name,
    operatorOib: operator.oib,
    paymentMethod: input.paymentMethod,
    currency,
    total: total.amount,
    totalNet: amounts.totalNet.amount,
    totalVat: amounts.totalVat.amount,
    totalConsumptionTax: amounts.totalConsumptionTax.amount,
    totalPassThrough: totalPassThrough.amount,
    sourceModule: source?.module ?? null,
    sourceId: source?.id ?? null,
    buyerName: buyer?.name ?? null,
    buyerAddress: buyer?.address ?? null,
    buyerOib: buyer?.oib ?? null,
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
 * Ring up a sale: steps 1 to 10 of "Issuing a receipt" in
 * docs/modules/till.md, in one database transaction. Either the
 * receipt, its number and its ledger entry all exist afterwards, or
 * none of them does.
 *
 * The transaction is the caller's. `issueReceipt` below opens one for a
 * sale over the counter; another module's sale reaches this through
 * `ReceiptIssuing` (`api/receipt-issuing.ts`), inside its own.
 *
 * `clientRequestId` must be a UUID; anything else is a programming
 * error and throws.
 */
export async function issueSaleInTx(
  tx: TenantTx,
  deps: Omit<TillDeps, 'accounts' | 'legalEntities'>,
  input: IssueReceiptInput,
  options: IssueOptions,
): Promise<Result<IssuedInTx, IssueReceiptError>> {
  const opened = await openSale(tx, deps, input);
  if (!isOk(opened)) return err(opened.error);
  if (opened.value.kind === 'repeat') {
    return ok({ details: opened.value.details, repeated: true });
  }
  const { sale } = opened.value;
  const { unit, currency } = sale;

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

  const lines: LineToIssue[] = [];
  for (const [index, line] of input.lines.entries()) {
    const lineNumber = index + 1;
    const articleId = line.articleId;
    const article = articles.get(articleId);
    if (article === undefined) {
      return err({ kind: 'ArticleNotFound', lineNumber, articleId });
    }
    // What a guest has already had is charged, on sale or not
    // (ADR 0023, decision 4). Over the counter it is refused.
    const chargeOffSale = options.offSaleArticles === 'charge';
    if (!article.isActive && !chargeOffSale) {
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
    if (!taxClass.isActive && !chargeOffSale) {
      return err({ kind: 'TaxClassInactive', lineNumber, articleId, taxClassId: taxClass.id });
    }

    lines.push({
      lineNumber,
      articleId,
      articleName: article.name,
      articleGroupName: article.articleGroupName,
      quantity: line.quantity,
      unitPrice: article.price,
      taxClassId: taxClass.id,
      vatRateBp: taxClass.vatRateBp,
      consumptionTaxRateBp: taxClass.consumptionTaxRateBp,
      passThroughAccountId: null,
    });
  }

  const issued = await completeSale(tx, deps, sale, {
    paymentMethod: input.paymentMethod,
    clientRequestId: input.clientRequestId,
    lines,
    source: null,
    // A sale over the counter is to nobody in particular: the tablet
    // has no screen for a buyer.
    buyer: null,
  });
  if (isOk(issued)) return issued;
  if (issued.error.kind === 'DocumentAlreadyIssued') {
    throw new Error('issueReceipt: a sale of the till names no document');
  }
  if (issued.error.kind === 'BusinessCashLimitExceeded') {
    throw new Error('issueReceipt: a sale of the till names no buyer');
  }
  return err(issued.error);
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
  return commitThenFiscalize(db, deps, input.businessUnitId, (tx) =>
    issueSaleInTx(tx, deps, input, { offSaleArticles: 'refuse' }),
  );
}

// Defined in `@bi/till-api`; see there.
export type { IssueReceiptError, IssueReceiptLineInput };
