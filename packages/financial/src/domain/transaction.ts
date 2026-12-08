import type { Currency, LegalEntityId, TransactionId } from '@bi/core';
import {
  SOURCE_KINDS,
  type SourceKind,
  TRANSACTION_STATUSES,
  type TransactionStatus,
  type transactions,
} from '../infrastructure/db/tables/transactions.js';
import { parseCurrencyFromDb } from './currency.js';

export { SOURCE_KINDS, TRANSACTION_STATUSES };
export type { SourceKind, TransactionStatus };

/**
 * Domain shape of a Transaction row, with closed-enum text columns
 * parsed into typed values and the brand applied to IDs. The
 * repository's row→domain mapper is the only construction site outside
 * this file's tests; downstream code receives `Transaction` and trusts
 * the typed values (per CLAUDE.md "Validation happens at the
 * boundary").
 *
 * Transaction is the carve-out from ADR 0009: posted Transactions are
 * immutable. There is no `is_active` / `deactivatedAt`. Reversal — a
 * balanced opposite-direction Transaction with `sourceKind = 'reversal'`
 * pointing back via `reversesTransactionId` — is the supported
 * correction mechanism. The original receives `reversedByTransactionId`
 * as its only post-posted-mutable column (alongside `updatedAt`).
 *
 * `effectiveDate` is a calendar date (the business day), not a
 * timestamp. JS `Date` at UTC midnight; HTTP serializes as
 * `YYYY-MM-DD`. Same convention as Period.
 *
 * `yearOfEffectiveDate` is a generated STORED column (computed by
 * Postgres from `effectiveDate`); INSERT/UPDATE cannot specify it. The
 * domain type carries it for read-side convenience (formatting the
 * human-readable transaction identifier "2026-001247" needs both year
 * and number).
 *
 * `currency` is `Currency` (parsed at the row mapper); single-currency-
 * per-Transaction in Phase 2. Phase 3 will reintroduce leg-level
 * currency for multi-currency support.
 *
 * `sourceId` is a polymorphic UUID without a FK — interpretation
 * depends on `sourceKind` ('invoice_issued' → Invoice.id, etc.). Carried
 * as `string | null` in the domain; the application layer interprets.
 *
 * `sourceModule` is the key of the operational module whose document
 * caused the Transaction, with that document's id in `sourceId`. Both
 * are set when `sourceKind` is `'module_document'`, and `sourceModule`
 * is null for every other kind (a DB CHECK holds this).
 *
 * `reversesTransactionId` and `reversedByTransactionId` are
 * mutually-exclusive nullable self-references; the cross-field CHECK
 * `transactions_reversal_source_kind_consistency_check` ties
 * `reversesTransactionId` to `sourceKind = 'reversal'` (iff). That a
 * reversal cannot itself be reversed is a service-layer rule, enforced
 * by `reverseTransaction`.
 *
 * `createdBy` accepts `SYSTEM_ACTOR_ID` for system-originated postings
 * (opening-balance imports, future scheduled jobs). Mirrors the Period
 * and SourceRecord precedents.
 */
export type Transaction = {
  readonly id: TransactionId;
  readonly tenantId: string;
  readonly legalEntityId: LegalEntityId;
  readonly transactionNumber: number;
  readonly effectiveDate: Date;
  readonly yearOfEffectiveDate: number;
  readonly postedAt: Date;
  readonly currency: Currency;
  readonly description: string | null;
  readonly sourceKind: SourceKind;
  readonly sourceModule: string | null;
  readonly sourceId: string | null;
  readonly status: TransactionStatus;
  readonly reversesTransactionId: TransactionId | null;
  readonly reversedByTransactionId: TransactionId | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly createdBy: string;
};

/**
 * Closed-enum parser for the `status` column. Used by the row→domain
 * mapper. Failure throws — by ADR 0014, closed-enum violations from the
 * DB are programmer errors (the CHECK should have caught them).
 */
export function parseTransactionStatus(raw: unknown): TransactionStatus {
  if (typeof raw !== 'string' || !TRANSACTION_STATUSES.includes(raw as TransactionStatus)) {
    throw new Error(
      `Transaction.status: expected one of ${TRANSACTION_STATUSES.join('|')}, got ${JSON.stringify(raw)}`,
    );
  }
  return raw as TransactionStatus;
}

/**
 * Closed-enum parser for the `source_kind` column. Used by the
 * row→domain mapper. Failure throws — see `parseTransactionStatus`.
 */
export function parseSourceKind(raw: unknown): SourceKind {
  if (typeof raw !== 'string' || !SOURCE_KINDS.includes(raw as SourceKind)) {
    throw new Error(
      `Transaction.source_kind: expected one of ${SOURCE_KINDS.join('|')}, got ${JSON.stringify(raw)}`,
    );
  }
  return raw as SourceKind;
}

/**
 * The human-readable identifier of a Transaction: the year of its
 * effective date and its number within that year, e.g. `2026-000042`.
 * Six digits, zero-padded; a longer number is printed in full.
 */
export function formatTransactionNumber(year: number, transactionNumber: number): string {
  return `${year}-${String(transactionNumber).padStart(6, '0')}`;
}

/**
 * Guard for the calendar-date convention: an effective date is a `Date`
 * at UTC midnight. Throws otherwise.
 *
 * A timestamp here is a programming error, not a user error, and a
 * dangerous one: the database keeps only the date part in UTC, so a
 * sale rung up at 00:30 in Zagreb and passed as "now" would be booked
 * on the previous day without any failure. Callers decide the business
 * day and build the date from it.
 */
export function assertCalendarDate(date: Date, context: string): void {
  if (Number.isNaN(date.getTime())) {
    throw new Error(`${context}: effective date is not a valid date`);
  }
  if (
    date.getUTCHours() !== 0 ||
    date.getUTCMinutes() !== 0 ||
    date.getUTCSeconds() !== 0 ||
    date.getUTCMilliseconds() !== 0
  ) {
    throw new Error(
      `${context}: effective date must be a calendar date at UTC midnight, got ${date.toISOString()}`,
    );
  }
}

/**
 * Row → domain mapper. Drizzle's branded `customType.fromDriver` brands
 * `id`, `legalEntityId`, `reversesTransactionId`,
 * `reversedByTransactionId`; we still need to:
 *   - Parse `currency` via `parseCurrencyFromDb` (DB CHECK invariant).
 *   - Parse `status` and `source_kind` into their closed-enum unions.
 *   - Cast `metadata` to `Record<string, unknown>` (no shape parsing,
 *     same convention as other entities).
 *
 * `effective_date` arrives as `Date` from Drizzle's
 * `date(..., { mode: 'date' })` driver. `posted_at`, `created_at`,
 * `updated_at` arrive as `Date` from the timestamptz driver. Pass
 * through.
 */
export function rowToTransaction(row: typeof transactions.$inferSelect): Transaction {
  return {
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    transactionNumber: row.transactionNumber,
    effectiveDate: row.effectiveDate,
    yearOfEffectiveDate: row.yearOfEffectiveDate,
    postedAt: row.postedAt,
    currency: parseCurrencyFromDb(row.currency, 'transactions.currency', row.id),
    description: row.description,
    sourceKind: parseSourceKind(row.sourceKind),
    sourceModule: row.sourceModule,
    sourceId: row.sourceId,
    status: parseTransactionStatus(row.status),
    reversesTransactionId: row.reversesTransactionId,
    reversedByTransactionId: row.reversedByTransactionId,
    metadata: row.metadata as Record<string, unknown>,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdBy: row.createdBy,
  };
}
