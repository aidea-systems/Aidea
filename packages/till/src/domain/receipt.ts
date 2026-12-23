import {
  type AccountId,
  type ArticleId,
  type BasisPoints,
  type BusinessPremisesCode,
  type BusinessUnitId,
  type CashRegisterCode,
  type CashRegisterId,
  type Currency,
  type LegalEntityId,
  type Money,
  type Oib,
  type ReceiptId,
  type StaffMemberId,
  type TaxClassId,
  type TillRegisterId,
  type TillShiftId,
  type TransactionId,
  isOk,
  money,
  parseBasisPoints,
  parseBusinessPremisesCode,
  parseCashRegisterCode,
  parseCurrency,
  parseOib,
} from '@bi/core';
import type { ReceiptBuyer } from '@bi/till-api';
import type { receiptLines } from '../infrastructure/db/tables/receipt-lines.js';
import type { receiptTaxes } from '../infrastructure/db/tables/receipt-taxes.js';
import type { receipts } from '../infrastructure/db/tables/receipts.js';

/**
 * What a receipt is: a sale, or the cancellation of one (a storno).
 * Paired with the DB CHECK `receipts_kind_check` in migration 0001
 * (ADR 0012), and with every CHECK there that names a kind.
 */
export const RECEIPT_KINDS = ['sale', 'cancellation'] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];

/**
 * Longest reason a cancellation may carry. Paired with the DB CHECK
 * `receipts_cancellation_reason_check` in migration 0001.
 */
export const CANCELLATION_REASON_MAX_LENGTH = 500;

/**
 * How a receipt can be paid. One method per receipt (ADR 0022,
 * decision 5). Paired with the DB CHECK `receipts_payment_method_check`
 * in migration 0000 (ADR 0012).
 */
export const PAYMENT_METHODS = ['cash', 'card'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** Paired with the DB CHECK `receipts_fiscal_status_check` in migration 0000. */
export const FISCAL_STATUSES = ['pending', 'fiscalized'] as const;
export type FiscalStatus = (typeof FISCAL_STATUSES)[number];

/**
 * Which fiscalization handles a receipt. Only the simulator exists.
 * Paired with the DB CHECK `receipts_fiscal_mode_check` in migration
 * 0000; the tax authority's test and production environments are added
 * there and here together.
 */
export const FISCAL_MODES = ['simulated'] as const;
export type FiscalMode = (typeof FISCAL_MODES)[number];

/**
 * What must be shown and printed with every receipt that no tax
 * authority has seen, which is every receipt whose `fiscalMode` is
 * `simulated`. The wording is the law's own for a document that is not
 * a fiscalized receipt (Zakon o fiskalizaciji, čl. 29).
 */
export const NOT_FISCALIZED_NOTICE = 'OVO NIJE FISKALIZIRANI RAČUN';

/**
 * The most pieces one line may carry. On a cancellation the quantity is
 * negative, down to minus this. Paired with the DB CHECK
 * `receipt_lines_quantity_check` in migration 0001.
 */
export const RECEIPT_LINE_QUANTITY_MAX = 9999;

/**
 * What the last failed fiscalization attempt said. `rejected`: the tax
 * authority (or the simulator in its place) refused the receipt, and
 * sending it again unchanged will fail again. `unavailable`: it could
 * not be reached or did not answer; try again.
 */
export type FiscalError = {
  readonly kind: 'rejected' | 'unavailable';
  readonly code: string;
  readonly message: string;
  /** ISO timestamp of the attempt. */
  readonly at: string;
};

/**
 * Domain shape of a Receipt row: one sale, or the cancellation of one.
 * Issued once and never edited; only the fiscal record (the seven
 * fields before `createdAt`) changes afterwards. See
 * docs/modules/till.md.
 *
 * `number` is the numeric part of the receipt number; as printed it is
 * `number/premisesCode/registerCode` (`formatReceiptNumber`).
 * `issuedAt` is the real moment; `businessDate` is the unit's business
 * day as a calendar date at UTC midnight.
 *
 * On a `cancellation` the totals are negative, `cancelsReceiptId` names
 * the sale it takes back and `cancellationReason` says why; the staff
 * member is whoever cancelled. On a `sale` both are null.
 *
 * `cancelledByReceiptId` is not a column. It is looked up when the
 * receipt is read: the cancellation that names this receipt, if there
 * is one. A receipt row itself never changes when it is cancelled.
 */
export type Receipt = {
  readonly id: ReceiptId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly legalEntityId: LegalEntityId;
  readonly tillRegisterId: TillRegisterId;
  readonly cashRegisterId: CashRegisterId;
  readonly premisesCode: BusinessPremisesCode;
  readonly registerCode: CashRegisterCode;
  readonly numberYear: number;
  readonly number: number;
  readonly issuedAt: Date;
  readonly businessDate: Date;
  readonly staffMemberId: StaffMemberId;
  readonly operatorName: string;
  readonly operatorOib: Oib;
  readonly paymentMethod: PaymentMethod;
  readonly total: Money;
  readonly totalNet: Money;
  readonly totalVat: Money;
  readonly totalConsumptionTax: Money;
  /**
   * What the pass-through lines come to: on the receipt and in its
   * total, in no tax line, and no revenue. Zero on a sale over the
   * counter. `totalNet + totalVat + totalConsumptionTax +
   * totalPassThrough` is `total`.
   */
  readonly totalPassThrough: Money;
  /**
   * Set together when the receipt was issued for another module's
   * document: that module's key and the document's id. Only that module
   * may have such a receipt cancelled.
   */
  readonly sourceModule: string | null;
  readonly sourceId: string | null;
  /**
   * The business the receipt was issued to, or null for a receipt to
   * nobody in particular (ADR 0022, "A receipt with a buyer"). Stored on
   * the receipt as given; a cancellation carries the buyer of the sale
   * it takes back. Its OIB can be a person's: never log it.
   */
  readonly buyer: ReceiptBuyer | null;
  readonly clientRequestId: string;
  readonly transactionId: TransactionId;
  readonly kind: ReceiptKind;
  readonly cancelsReceiptId: ReceiptId | null;
  readonly cancellationReason: string | null;
  readonly cancelledByReceiptId: ReceiptId | null;
  /** The till shift the receipt was issued in. */
  readonly shiftId: TillShiftId;
  readonly fiscalStatus: FiscalStatus;
  readonly fiscalMode: FiscalMode;
  readonly zki: string | null;
  readonly jir: string | null;
  readonly fiscalizedAt: Date | null;
  readonly fiscalAttempts: number;
  readonly fiscalLastError: FiscalError | null;
  readonly createdAt: Date;
};

/**
 * One line of a receipt, with everything copied at issue. On a
 * cancellation `quantity` and `lineTotal` are negative and `unitPrice`
 * is what it was.
 *
 * A line of a sale over the counter is an article: `articleId` and
 * `taxClassId` are set. On a receipt for another module's document
 * `articleId` is null and `articleName` holds the module's description.
 * A **pass-through line** (`passThroughAccountId` set) is neither
 * revenue nor a base for VAT: it has no tax class and rates of zero,
 * and is owed to that account.
 */
export type ReceiptLine = {
  readonly lineNumber: number;
  readonly articleId: ArticleId | null;
  readonly articleName: string;
  readonly articleGroupName: string | null;
  readonly quantity: number;
  /** For one piece, tax included. */
  readonly unitPrice: Money;
  readonly lineTotal: Money;
  readonly taxClassId: TaxClassId | null;
  readonly vatRateBp: BasisPoints;
  readonly consumptionTaxRateBp: BasisPoints;
  readonly passThroughAccountId: AccountId | null;
};

/** Is this line a pass-through amount: on the receipt, and no part of what was sold? */
export const isPassThroughLine = (line: Pick<ReceiptLine, 'passThroughAccountId'>): boolean =>
  line.passThroughAccountId !== null;

/**
 * One row of a receipt's tax breakdown: everything on the receipt that
 * is taxed at this pair of rates. `net + vat + consumptionTax` is
 * `gross`.
 */
export type ReceiptTax = {
  readonly vatRateBp: BasisPoints;
  readonly consumptionTaxRateBp: BasisPoints;
  readonly gross: Money;
  readonly net: Money;
  readonly vat: Money;
  readonly consumptionTax: Money;
};

/**
 * Enough of another receipt to name it on a screen or a printout: a
 * cancellation shows the number of the receipt it cancels, and a
 * cancelled receipt the number of its cancellation.
 */
export type ReceiptReference = Pick<
  Receipt,
  'id' | 'number' | 'premisesCode' | 'registerCode' | 'issuedAt'
>;

/**
 * A receipt as it is read: with its lines in order, its tax breakdown,
 * and the receipt on the other end of a cancellation, if there is one
 * (`cancels` on a cancellation, `cancelledBy` on a cancelled sale).
 */
export type ReceiptWithDetails = {
  readonly receipt: Receipt;
  readonly lines: readonly ReceiptLine[];
  readonly taxes: readonly ReceiptTax[];
  readonly cancels: ReceiptReference | null;
  readonly cancelledBy: ReceiptReference | null;
};

/**
 * Who issued a receipt, as a printed receipt says it (ADR 0022, "Printing
 * a receipt"): the company, and the business premises its register is in.
 *
 * `premises.code` is the receipt's own, stored when it was issued. The
 * company's name and OIB and the premises' name and address are **not**
 * stored on a receipt: they are read from the financial core when the
 * receipt is read (`readReceiptIssuer`), as they are then.
 */
export type ReceiptIssuer = {
  readonly name: string;
  readonly oib: Oib;
  readonly premises: {
    readonly code: BusinessPremisesCode;
    readonly name: string;
    readonly address: {
      readonly street: string;
      readonly postalCode: string;
      readonly city: string;
      readonly country: string;
    };
  };
};

/** The receipt number as printed: `1234/POSL1/2`. */
export function formatReceiptNumber(
  receipt: Pick<Receipt, 'number' | 'premisesCode' | 'registerCode'>,
): string {
  return `${receipt.number}/${receipt.premisesCode}/${receipt.registerCode}`;
}

// ---------------------------------------------------------------------------
// Row to domain mappers. Every closed-set or branded text column is
// guarded by a DB CHECK or was written by this module from a typed
// value, so a value its parser refuses is a broken invariant: throw.
// ---------------------------------------------------------------------------

function broken(column: string, value: unknown, id: string): never {
  throw new Error(`${column}: unexpected value ${JSON.stringify(value)} on ${id}`);
}

function currencyFromDb(raw: string, id: string): Currency {
  const parsed = parseCurrency(raw);
  return isOk(parsed) ? parsed.value : broken('receipts.currency', raw, id);
}

function basisPointsFromDb(raw: number, column: string, id: string): BasisPoints {
  const parsed = parseBasisPoints(raw);
  return isOk(parsed) ? parsed.value : broken(column, raw, id);
}

export function parsePaymentMethod(raw: unknown): PaymentMethod | null {
  return PAYMENT_METHODS.find((m) => m === raw) ?? null;
}

function fiscalErrorFromDb(raw: unknown, id: string): FiscalError | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object') return broken('receipts.fiscal_last_error', raw, id);
  const r = raw as Record<string, unknown>;
  if (
    (r.kind !== 'rejected' && r.kind !== 'unavailable') ||
    typeof r.code !== 'string' ||
    typeof r.message !== 'string' ||
    typeof r.at !== 'string'
  ) {
    return broken('receipts.fiscal_last_error', raw, id);
  }
  return { kind: r.kind, code: r.code, message: r.message, at: r.at };
}

/**
 * The buyer of a row: all three columns or none, which
 * `receipts_buyer_consistency_check` holds. Neither the name nor the
 * OIB is put into the message of a broken row: they can be a person's.
 */
function buyerFromDb(row: typeof receipts.$inferSelect): ReceiptBuyer | null {
  if (row.buyerName === null && row.buyerAddress === null && row.buyerOib === null) return null;
  if (row.buyerName === null || row.buyerAddress === null || row.buyerOib === null) {
    return broken('receipts.buyer_*', '(a buyer in part)', row.id);
  }
  const oib = parseOib(row.buyerOib);
  if (!isOk(oib)) return broken('receipts.buyer_oib', '(not a valid OIB)', row.id);
  return { name: row.buyerName, address: row.buyerAddress, oib: oib.value };
}

/** `cancelledByReceiptId` is looked up by the query; see `Receipt`. */
export function rowToReceipt(
  row: typeof receipts.$inferSelect,
  cancelledByReceiptId: ReceiptId | null,
): Receipt {
  const currency = currencyFromDb(row.currency, row.id);
  const kind = RECEIPT_KINDS.find((k) => k === row.kind);
  if (kind === undefined) return broken('receipts.kind', row.kind, row.id);
  const premisesCode = parseBusinessPremisesCode(row.premisesCode);
  const registerCode = parseCashRegisterCode(row.registerCode);
  const operatorOib = parseOib(row.operatorOib);
  const paymentMethod = parsePaymentMethod(row.paymentMethod);
  const fiscalStatus = FISCAL_STATUSES.find((s) => s === row.fiscalStatus);
  const fiscalMode = FISCAL_MODES.find((m) => m === row.fiscalMode);
  if (!isOk(premisesCode)) return broken('receipts.premises_code', row.premisesCode, row.id);
  if (!isOk(registerCode)) return broken('receipts.register_code', row.registerCode, row.id);
  // The OIB itself is not put into the message: it is personal data.
  if (!isOk(operatorOib)) return broken('receipts.operator_oib', '(not a valid OIB)', row.id);
  if (paymentMethod === null) return broken('receipts.payment_method', row.paymentMethod, row.id);
  if (fiscalStatus === undefined) return broken('receipts.fiscal_status', row.fiscalStatus, row.id);
  if (fiscalMode === undefined) return broken('receipts.fiscal_mode', row.fiscalMode, row.id);
  const buyer = buyerFromDb(row);

  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    legalEntityId: row.legalEntityId,
    tillRegisterId: row.tillRegisterId,
    cashRegisterId: row.cashRegisterId,
    premisesCode: premisesCode.value,
    registerCode: registerCode.value,
    numberYear: row.numberYear,
    number: row.number,
    issuedAt: row.issuedAt,
    businessDate: row.businessDate,
    staffMemberId: row.staffMemberId,
    operatorName: row.operatorName,
    operatorOib: operatorOib.value,
    paymentMethod,
    total: money(row.total, currency),
    totalNet: money(row.totalNet, currency),
    totalVat: money(row.totalVat, currency),
    totalConsumptionTax: money(row.totalConsumptionTax, currency),
    totalPassThrough: money(row.totalPassThrough, currency),
    sourceModule: row.sourceModule,
    sourceId: row.sourceId,
    buyer,
    clientRequestId: row.clientRequestId,
    transactionId: row.transactionId,
    kind,
    cancelsReceiptId: row.cancelsReceiptId,
    cancellationReason: row.cancellationReason,
    cancelledByReceiptId,
    shiftId: row.shiftId,
    fiscalStatus,
    fiscalMode,
    zki: row.zki,
    jir: row.jir,
    fiscalizedAt: row.fiscalizedAt,
    fiscalAttempts: row.fiscalAttempts,
    fiscalLastError: fiscalErrorFromDb(row.fiscalLastError, row.id),
    createdAt: row.createdAt,
  };
}

/** Lines and tax lines have no currency column: it is the receipt's. */
export function rowToReceiptLine(
  row: typeof receiptLines.$inferSelect,
  currency: Currency,
): ReceiptLine {
  return {
    lineNumber: row.lineNumber,
    articleId: row.articleId,
    articleName: row.articleName,
    articleGroupName: row.articleGroupName,
    quantity: row.quantity,
    unitPrice: money(row.unitPrice, currency),
    lineTotal: money(row.lineTotal, currency),
    taxClassId: row.taxClassId,
    vatRateBp: basisPointsFromDb(row.vatRateBp, 'receipt_lines.vat_rate_bp', row.id),
    consumptionTaxRateBp: basisPointsFromDb(
      row.consumptionTaxRateBp,
      'receipt_lines.consumption_tax_rate_bp',
      row.id,
    ),
    passThroughAccountId: row.passThroughAccountId,
  };
}

export function rowToReceiptTax(
  row: typeof receiptTaxes.$inferSelect,
  currency: Currency,
): ReceiptTax {
  return {
    vatRateBp: basisPointsFromDb(row.vatRateBp, 'receipt_taxes.vat_rate_bp', row.id),
    consumptionTaxRateBp: basisPointsFromDb(
      row.consumptionTaxRateBp,
      'receipt_taxes.consumption_tax_rate_bp',
      row.id,
    ),
    gross: money(row.gross, currency),
    net: money(row.net, currency),
    vat: money(row.vat, currency),
    consumptionTax: money(row.consumptionTax, currency),
  };
}
