import type {
  AccountId,
  ArticleId,
  BusinessUnitId,
  Currency,
  Money,
  Oib,
  PeriodId,
  ReceiptId,
  Result,
  StaffMemberId,
  TaxClassId,
  TillRegisterId,
} from '@bi/core';
import type { Database, TenantTx } from '@bi/db';
import type { PostTransactionError, ReverseTransactionError } from '@bi/financial-api';

/**
 * How a sale is paid. One method per receipt (ADR 0022, decision 5).
 * The till's own list, `PAYMENT_METHODS` in `@bi/till`, and the CHECK
 * on `app.receipts` hold the same two values.
 */
export type PaymentMethod = 'cash' | 'card';

/**
 * Longest name and address of a receipt's buyer. Paired with the DB
 * CHECKs `receipts_buyer_name_check` and `receipts_buyer_address_check`
 * (till migration 0005); change both in the same commit.
 */
export const RECEIPT_BUYER_NAME_MAX_LENGTH = 200;
export const RECEIPT_BUYER_ADDRESS_MAX_LENGTH = 300;

/**
 * The business a receipt is issued to, when it asked for the receipt in
 * its own name (ADR 0022, "A receipt with a buyer"): its name, its
 * address as one line, and its Croatian OIB. The three stand on the
 * receipt as given and the OIB goes to the tax authority with it.
 *
 * `name` and `address` are trimmed, not empty and within the bounds
 * above; whoever builds one has checked. **The OIB can be a person's**
 * (a sole trader's): never log a buyer.
 */
export type ReceiptBuyer = {
  readonly name: string;
  readonly address: string;
  readonly oib: Oib;
};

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
 * One line of a receipt issued for another module's document.
 *
 *   - `sale`: something the unit sold that is not a catalog article. A
 *     description, a whole quantity, a price for one **with tax in
 *     it**, and a tax class of the unit's company. The till reads the
 *     class's rates itself.
 *   - `pass_through`: an amount that is neither revenue nor a base for
 *     VAT, a hotel guest's tourist tax for one. A description, a whole
 *     quantity, an amount for one, and the liability account it is owed
 *     to. It is on the receipt and in its total, in no tax line, and
 *     the ledger credits it to that account.
 *
 * A description is 1 to 120 characters; a quantity a whole number from
 * 1 to 9999; an amount not negative. A module that sends anything else
 * has a bug, and the till throws.
 */
export type IssueDocumentLineInput =
  | {
      kind: 'sale';
      description: string;
      /** A heading the line stands under on the receipt, if it has one. */
      groupName?: string;
      quantity: number;
      unitPrice: Money;
      taxClassId: TaxClassId;
    }
  | {
      kind: 'pass_through';
      description: string;
      quantity: number;
      unitAmount: Money;
      accountId: AccountId;
    };

/**
 * A document of another module for the till to issue a receipt for
 * (ADR 0022, "Receipts for another module's document"): a hotel
 * guest's bill.
 *
 * **This is the one way an amount reaches a receipt from outside the
 * till.** It comes from the module that keeps the document, never from
 * a client: the module is trusted for what a line is and what it
 * costs, as the catalog is for an article.
 *
 * `sourceModule` is the calling module's key and `sourceId` its
 * document's id, a UUID. A document has one receipt.
 */
export type IssueDocumentInTxInput = {
  businessUnitId: BusinessUnitId;
  /** Who takes the payment. Never log it. */
  staffSessionToken: string;
  tillRegisterId: TillRegisterId;
  paymentMethod: PaymentMethod;
  /** A UUID. Anything else is a programming error and throws. */
  clientRequestId: string;
  sourceModule: string;
  sourceId: string;
  /** In the order they stand on the receipt. */
  lines: readonly IssueDocumentLineInput[];
  /**
   * The business the receipt is issued to, when the document is to be
   * in its name. Left out for a receipt to nobody in particular. A
   * malformed name or address is a programming error and throws.
   */
  buyer?: ReceiptBuyer;
};

/**
 * Why a module's document got no receipt. `lineNumber` is the line's
 * position in the input, counted from 1.
 *
 *   - `LineCurrencyMismatch`: a line is in another currency than the
 *     register's.
 *   - `TaxClassNotFound`: no such tax class in the unit's company.
 *   - `PassThroughAccountNotUsable`: the account is not an active,
 *     postable liability account of the unit's company.
 *   - `DocumentAlreadyIssued`: the document has a receipt already.
 *   - `BusinessCashLimitExceeded`: the receipt names a buyer, is paid in
 *     cash and comes to more than one business may pay another in cash
 *     for one receipt (700.00 EUR; Zakon o fiskalizaciji, čl. 30 st. 3).
 *
 * The rest are what refuses a sale over the counter.
 */
export type IssueDocumentError =
  | OperatorError
  | BusinessUnitGateError
  | { kind: 'TillNotSetUp'; businessUnitId: BusinessUnitId }
  | RegisterError
  | { kind: 'NoLines' }
  | {
      kind: 'LineCurrencyMismatch';
      lineNumber: number;
      lineCurrency: Currency;
      registerCurrency: Currency;
    }
  | { kind: 'TaxClassNotFound'; lineNumber: number; taxClassId: TaxClassId }
  | {
      kind: 'PassThroughAccountNotUsable';
      lineNumber: number;
      accountId: AccountId;
      reason: 'not_found' | 'inactive' | 'not_postable' | 'not_a_liability';
    }
  | { kind: 'ZeroTotal' }
  | { kind: 'BusinessCashLimitExceeded'; limit: Money; total: Money }
  | NoOpenShiftError
  | { kind: 'AccountingPeriodClosed'; businessDate: Date; periodId: PeriodId }
  | { kind: 'LedgerRefused'; error: PostTransactionError }
  | { kind: 'DocumentAlreadyIssued'; receiptId: ReceiptId };

/**
 * The receipt a document got, with what the module may want to keep
 * beside its own record: the number as printed, the moment and the
 * total. `repeated` as on `IssuedSaleRef`.
 */
export type IssuedDocumentRef = IssuedSaleRef & {
  /** `1234/POSL1/2`. */
  readonly number: string;
  readonly issuedAt: Date;
  /** What the guest pays: everything on the receipt. */
  readonly total: Money;
  readonly paymentMethod: PaymentMethod;
};

/**
 * Why a cancellation was refused.
 *
 *   - `ReceiptNotFound` also covers a receipt of another business unit.
 *   - `ClientRequestIdAlreadyUsed`: the id was used for some other
 *     receipt of this unit, so this is not a repeat of an earlier
 *     cancellation of this receipt. `receiptId` is that other receipt.
 *   - `TillRegisterNotUsable` and `NoOpenShift` are about the register
 *     that issued the receipt; a cancellation is issued on the same
 *     one, in the shift that is open there now.
 *   - `LedgerRefused` means the receipt's ledger entry is not in the
 *     state the till expects, which the ledger's own rule about module
 *     documents is there to prevent.
 *   - `ReceiptOwnedByModule`: the receipt was issued for a module's
 *     document, a hotel guest's bill for one, and somebody else asks.
 *     A cancellation rung up at the till would leave that module
 *     believing its document was invoiced, so only that module may ask
 *     for it (ADR 0022, "Receipts for another module's document").
 */
/**
 * The staff member at the till does not hold a permission the step asks
 * (ADR 0026, decision 16). The words are `STAFF_PERMISSIONS` of
 * `@bi/org-api`; the till asks `cancel-receipts` to cancel a receipt and
 * `take-back-cash` to reverse a cash movement.
 */
export type StaffNotPermittedError = {
  kind: 'StaffNotPermitted';
  staffMemberId: StaffMemberId;
  permission: 'cancel-receipts' | 'take-back-cash';
};

export type CancelReceiptError =
  | OperatorError
  | StaffNotPermittedError
  | BusinessUnitGateError
  | { kind: 'InvalidCancellationReason' }
  | { kind: 'ClientRequestIdAlreadyUsed'; receiptId: ReceiptId }
  | { kind: 'ReceiptNotFound'; receiptId: ReceiptId }
  | { kind: 'CannotCancelACancellation'; receiptId: ReceiptId }
  | { kind: 'ReceiptAlreadyCancelled'; receiptId: ReceiptId; cancelledByReceiptId: ReceiptId }
  | { kind: 'ReceiptOwnedByModule'; receiptId: ReceiptId; module: string }
  | RegisterError
  | NoOpenShiftError
  | { kind: 'AccountingPeriodClosed'; businessDate: Date; periodId: PeriodId }
  | { kind: 'LedgerRefused'; error: ReverseTransactionError };

/**
 * A receipt issued for a module's document, to be cancelled for that
 * module (ADR 0022, "Receipts for another module's document", as
 * amended).
 *
 * `sourceModule` is the key of the module that asks; the receipt must
 * have been issued for a document of that very module. `reason` is 1 to
 * 500 characters, already trimmed; anything else is refused with
 * `InvalidCancellationReason`.
 */
export type CancelDocumentInTxInput = {
  businessUnitId: BusinessUnitId;
  /** Who cancels. Never log it. */
  staffSessionToken: string;
  sourceModule: string;
  /** The receipt to cancel: the one issued for the module's document. */
  receiptId: ReceiptId;
  reason: string;
  /** A UUID. Anything else is a programming error and throws. */
  clientRequestId: string;
};

/**
 * The cancellation a document's receipt got. `receiptId` is the
 * cancellation's own, `number` its number as printed, `total` what it
 * takes back: the original's total, negated.
 *
 * `repeated` is true when this request had been answered before: the
 * cancellation existed, and nothing was issued by this call.
 */
export type CancelledDocumentRef = {
  readonly receiptId: ReceiptId;
  readonly repeated: boolean;
  /** `1235/POSL1/2`. */
  readonly number: string;
  readonly issuedAt: Date;
  readonly total: Money;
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
   * Issue the receipt of another module's document in the caller's open
   * tenant transaction: the same receipt as a sale's, with the lines
   * the module gives and under the same contract as `issueSaleInTx`.
   * **Call it last.**
   */
  issueDocumentInTx(
    tx: TenantTx,
    input: IssueDocumentInTxInput,
  ): Promise<Result<IssuedDocumentRef, IssueDocumentError>>;

  /**
   * Cancel the receipt of the caller's own document in the caller's
   * open tenant transaction: the till's cancellation in every step
   * (the same register, its open shift, the next number, the lines
   * negated, the ledger entry reversed), for the module the receipt
   * was issued for and for nobody else. Under the same contract as
   * `issueSaleInTx`. **Call it last.**
   *
   * A module that names itself for a receipt that was issued for no
   * document has a bug, and this throws.
   */
  cancelDocumentInTx(
    tx: TenantTx,
    input: CancelDocumentInTxInput,
  ): Promise<Result<CancelledDocumentRef, CancelReceiptError>>;

  /**
   * Fiscalize a receipt issued by `issueSaleInTx`, `issueDocumentInTx`
   * or `cancelDocumentInTx`, after the caller's transaction has
   * committed. Calling it before the commit finds no receipt.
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
