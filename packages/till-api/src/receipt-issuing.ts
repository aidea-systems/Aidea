import type {
  ArticleId,
  BusinessUnitId,
  Currency,
  PeriodId,
  ReceiptId,
  Result,
  StaffMemberId,
  TaxClassId,
  TillRegisterId,
} from '@bi/core';
import type { Database, TenantTx } from '@bi/db';
import type { PostTransactionError } from '@bi/financial-api';

/**
 * How a sale is paid. One method per receipt (ADR 0022, decision 5).
 * The till's own list, `PAYMENT_METHODS` in `@bi/till`, and the CHECK
 * on `app.receipts` hold the same two values.
 */
export type PaymentMethod = 'cash' | 'card';

/** A business unit that cannot sell: it is not in the caller's tenant, or it is closed. */
export type BusinessUnitGateError =
  | { kind: 'BusinessUnitNotFound'; businessUnitId: BusinessUnitId }
  | { kind: 'BusinessUnitInactive'; businessUnitId: BusinessUnitId };

/**
 * `StaffSessionNotValid` covers every way of not being logged in at
 * this venue alike; `org` does not say which.
 */
export type OperatorError =
  | { kind: 'StaffSessionNotValid' }
  | { kind: 'StaffMemberHasNoOib'; staffMemberId: StaffMemberId };

/** Why a register that is attached to the unit cannot issue a receipt right now. */
export type TillRegisterNotUsableReason =
  | 'till_register_inactive'
  | 'cash_register_inactive'
  | 'premises_inactive'
  | 'no_linked_account';

export type RegisterError =
  | { kind: 'TillRegisterNotFound'; tillRegisterId: TillRegisterId }
  | {
      kind: 'TillRegisterNotUsable';
      tillRegisterId: TillRegisterId;
      reason: TillRegisterNotUsableReason;
    };

export type NoOpenShiftError = { kind: 'NoOpenShift'; tillRegisterId: TillRegisterId };

export type IssueReceiptLineInput = {
  articleId: ArticleId;
  /** A whole number of pieces, 1 to the till's `RECEIPT_LINE_QUANTITY_MAX`. */
  quantity: number;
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
 * A sale for the till to issue a receipt for, from a module that keeps
 * what was sold until it is paid (a tab of `table-service`).
 *
 * Articles and quantities, never amounts: the till reads prices and tax
 * rates itself, as for every sale.
 *
 * `offSaleArticles` says what to do with an article that is no longer
 * on sale. A sale over the counter refuses it. A module whose guest has
 * already had it passes `charge`: the article, and its tax class even
 * if that was deactivated since, are charged as they now stand
 * (ADR 0023, decision 4).
 */
export type IssueSaleInTxInput = {
  businessUnitId: BusinessUnitId;
  /** Who takes the payment. Never log it. */
  staffSessionToken: string;
  tillRegisterId: TillRegisterId;
  paymentMethod: PaymentMethod;
  /** A UUID. Anything else is a programming error and throws. */
  clientRequestId: string;
  lines: readonly IssueReceiptLineInput[];
  offSaleArticles: 'refuse' | 'charge';
};

/**
 * `repeated` is true when a receipt already existed in the business
 * unit for this client request id. Nothing was issued by this call, and
 * **the receipt may be of another sale altogether**: the till does not
 * compare the request with the one that made it. The caller decides
 * what that means for its own document.
 */
export type IssuedSaleRef = {
  readonly receiptId: ReceiptId;
  readonly repeated: boolean;
};

/**
 * How a module that depends on `till` has a receipt issued for a sale
 * it has kept (ADR 0023, decision 6).
 *
 * Two steps, because a receipt is stored first and fiscalized after
 * (ADR 0022, decision 6):
 *
 *   1. `issueSaleInTx`, inside the caller's own transaction, together
 *      with the caller's change to its own document;
 *   2. `fiscalizeAfterCommit`, once that transaction has committed.
 *
 * The implementation lives in `@bi/till` and is supplied by the
 * composition root.
 */
export type ReceiptIssuing = {
  /**
   * Issue the receipt of a sale in the caller's open tenant
   * transaction: number, tax lines and ledger entry, with every rule
   * of a sale over the counter.
   *
   * Contract, the same as the ledger's: `err` means nothing was written
   * and no number was used, and the caller's transaction is still
   * usable; anything unexpected throws.
   *
   * **Call it last.** It takes the register's numbering lock, which is
   * held until the caller's transaction ends; every other sale on that
   * register waits for it.
   */
  issueSaleInTx(
    tx: TenantTx,
    input: IssueSaleInTxInput,
  ): Promise<Result<IssuedSaleRef, IssueReceiptError>>;

  /**
   * Fiscalize a receipt issued by `issueSaleInTx`, after the caller's
   * transaction has committed. Calling it before the commit finds no
   * receipt.
   *
   * Never throws and never undoes the sale. `fault` is set when the
   * attempt could not even be recorded on the receipt, which then
   * stands as `pending`; the caller logs it.
   */
  fiscalizeAfterCommit(
    db: Database,
    businessUnitId: BusinessUnitId,
    receiptId: ReceiptId,
  ): Promise<{ readonly fault: { readonly error: unknown } | null }>;
};
