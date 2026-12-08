import type {
  AccountId,
  BankAccountId,
  CashRegisterId,
  Currency,
  LegalEntityId,
  Money,
  PartyId,
  PeriodId,
  Result,
  TransactionId,
} from '@bi/core';
import type { TenantTx } from '@bi/db';

/**
 * The causes a caller may give for a posting today.
 *
 * `reversal` is not here: only `reverseTransaction` sets it. The
 * remaining values of the database's closed set wait for Invoice and
 * Payment.
 */
export type PostableSourceKind = 'adjustment' | 'opening_balance' | 'system' | 'module_document';

/**
 * What caused a posting.
 *
 * An operational module that posts on behalf of one of its own
 * documents (the till, for a receipt) uses `module_document` and names
 * itself and the document: `sourceModule` is its module key and
 * `sourceId` the document's id, a UUID (ADR 0022). A document causes at
 * most one Transaction; posting the same one again is refused with
 * `SourceDocumentAlreadyPosted`.
 *
 * The other kinds name nothing.
 */
export type PostTransactionSource =
  | { sourceKind: 'adjustment' | 'opening_balance' | 'system' }
  | { sourceKind: 'module_document'; sourceModule: string; sourceId: string };

/**
 * One side of a posting.
 *
 * `amount` is `Money` and must be positive; the direction says which
 * side it is on. All legs of one posting must share a currency, and
 * that currency becomes the Transaction's.
 *
 * `tags` is how a module marks the leg as its own. Every leg posted on
 * behalf of a business unit carries `org.unit_id` (ADR 0018).
 */
export type PostTransactionLegInput = {
  accountId: AccountId;
  direction: 'debit' | 'credit';
  amount: Money;
  partyId?: PartyId;
  bankAccountId?: BankAccountId;
  cashRegisterId?: CashRegisterId;
  tags?: Record<string, unknown>;
  description?: string;
};

/**
 * What a caller hands to `postTransaction`.
 *
 * `effectiveDate` is the business day as a calendar date: a `Date` at
 * UTC midnight. Passing a timestamp is a programming error and throws,
 * because it would silently land on the wrong day.
 *
 * Legs are numbered from 1 in the order given.
 */
export type PostTransactionInput = {
  legalEntityId: LegalEntityId;
  effectiveDate: Date;
  description?: string;
  metadata?: Record<string, unknown>;
  legs: readonly PostTransactionLegInput[];
} & PostTransactionSource;

/**
 * The effective date falls inside a Period that is closed or locked.
 * `periodId` is the most specific such Period (a month before its
 * quarter, a quarter before its year).
 */
export type PeriodNotOpenError = {
  kind: 'PeriodNotOpen';
  periodId: PeriodId;
  status: 'closed' | 'locked';
  effectiveDate: Date;
};

/**
 * Why a posting was refused. `lineNumber` is the leg's position in the
 * input, counted from 1.
 *
 * `AccountNotFound`, `PartyNotFound`, `BankAccountNotFound` and
 * `CashRegisterNotFound` also cover a row that exists but belongs to
 * another legal entity.
 *
 * `SourceDocumentAlreadyPosted` can only answer a `module_document`
 * posting: the document already has its Transaction, whose id is given.
 */
export type PostTransactionError =
  | { kind: 'LegalEntityNotFound'; legalEntityId: LegalEntityId }
  | {
      kind: 'SourceDocumentAlreadyPosted';
      sourceModule: string;
      sourceId: string;
      transactionId: TransactionId;
    }
  | { kind: 'TooFewLegs'; legCount: number }
  | { kind: 'NonPositiveLegAmount'; lineNumber: number }
  | { kind: 'MixedCurrencies'; currencies: readonly Currency[] }
  | { kind: 'UnbalancedTransaction'; totalDebit: Money; totalCredit: Money }
  | { kind: 'AccountNotFound'; lineNumber: number; accountId: AccountId }
  | { kind: 'AccountInactive'; lineNumber: number; accountId: AccountId }
  | { kind: 'AccountNotPostable'; lineNumber: number; accountId: AccountId }
  | {
      kind: 'AccountCurrencyMismatch';
      lineNumber: number;
      accountId: AccountId;
      accountCurrency: Currency;
      transactionCurrency: Currency;
    }
  | { kind: 'PartyNotFound'; lineNumber: number; partyId: PartyId }
  | { kind: 'BankAccountNotFound'; lineNumber: number; bankAccountId: BankAccountId }
  | { kind: 'CashRegisterNotFound'; lineNumber: number; cashRegisterId: CashRegisterId }
  | PeriodNotOpenError;

/**
 * What a caller hands to `reverseTransaction`.
 *
 * `effectiveDate` defaults to the original's. Give another date to
 * reverse an entry whose Period has since been closed. `reason` is
 * stored on the reversal.
 *
 * `onBehalfOfModule` is the key of the module that is reversing an
 * entry it caused itself, as part of cancelling its own document (the
 * till, cancelling a receipt). A Transaction caused by a module's
 * document is reversed only this way: without the module's name, or
 * with another module's, the reversal is refused with
 * `TransactionOwnedByModule`. A caller that is not a module leaves it
 * out. Naming a module for a Transaction that is not a module's
 * document is a programming error and throws.
 */
export type ReverseTransactionInput = {
  transactionId: TransactionId;
  effectiveDate?: Date;
  reason?: string;
  onBehalfOfModule?: string;
};

/**
 * `TransactionOwnedByModule`: the Transaction was caused by a document
 * of `sourceModule`, and only that module may reverse it. Reversing it
 * from outside would take the document's effect out of the ledger while
 * the document itself still stands.
 */
export type ReverseTransactionError =
  | { kind: 'TransactionNotFound'; transactionId: TransactionId }
  | { kind: 'CannotReverseAReversal'; transactionId: TransactionId }
  | {
      kind: 'TransactionAlreadyReversed';
      transactionId: TransactionId;
      reversedByTransactionId: TransactionId;
    }
  | { kind: 'TransactionOwnedByModule'; transactionId: TransactionId; sourceModule: string }
  | PeriodNotOpenError;

/**
 * What another module keeps about a Transaction it caused: enough to
 * store a reference and to show the number. `year` and
 * `transactionNumber` together are the human-readable identifier
 * ("2026-000042").
 */
export type PostedTransactionRef = {
  readonly id: TransactionId;
  readonly legalEntityId: LegalEntityId;
  readonly year: number;
  readonly transactionNumber: number;
  readonly effectiveDate: Date;
  readonly currency: Currency;
};

/**
 * Write access to the ledger for other modules. This is the only way a
 * module puts anything into the ledger (CLAUDE.md, "Financial core is
 * the canonical ledger").
 *
 * Both operations run on the caller's open tenant transaction and open
 * none of their own. A module stores its own record and posts it in the
 * same transaction, so either both exist or neither does (ADR 0017).
 *
 * An `err` result means nothing was written and the caller's
 * transaction is still usable. Anything unexpected throws, which aborts
 * the caller's transaction.
 *
 * Post last. The number lock (ADR 0016) is held until the caller's
 * transaction ends, and every other posting for the same legal entity
 * and year waits for it.
 *
 * The implementation lives in `@bi/financial` and is supplied by the
 * composition root.
 */
export type LedgerPosting = {
  postTransaction(
    tx: TenantTx,
    input: PostTransactionInput,
  ): Promise<Result<PostedTransactionRef, PostTransactionError>>;
  reverseTransaction(
    tx: TenantTx,
    input: ReverseTransactionInput,
  ): Promise<Result<PostedTransactionRef, ReverseTransactionError>>;
};
