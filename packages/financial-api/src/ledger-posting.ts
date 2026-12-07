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
 * `reversal` is not here: only `reverseTransaction` sets it. The kind an
 * operational module uses for its own postings is added together with
 * the first such module (see docs/backlog.md, "Source kind for postings
 * made by operational modules"). The remaining values of the database's
 * closed set wait for Invoice and Payment.
 */
export type PostableSourceKind = 'adjustment' | 'opening_balance' | 'system';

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
  sourceKind: PostableSourceKind;
  description?: string;
  metadata?: Record<string, unknown>;
  legs: readonly PostTransactionLegInput[];
};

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
 */
export type PostTransactionError =
  | { kind: 'LegalEntityNotFound'; legalEntityId: LegalEntityId }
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
 */
export type ReverseTransactionInput = {
  transactionId: TransactionId;
  effectiveDate?: Date;
  reason?: string;
};

export type ReverseTransactionError =
  | { kind: 'TransactionNotFound'; transactionId: TransactionId }
  | { kind: 'CannotReverseAReversal'; transactionId: TransactionId }
  | {
      kind: 'TransactionAlreadyReversed';
      transactionId: TransactionId;
      reversedByTransactionId: TransactionId;
    }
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
