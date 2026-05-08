import type { LegalEntityId, TransactionId } from '@bi/core';
import { type SQL, and, asc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { type TransactionLeg, rowToTransactionLeg } from '../../domain/transaction-leg.js';
import { type Transaction, rowToTransaction } from '../../domain/transaction.js';
import { transactionLegs } from '../db/tables/transaction-legs.js';
import {
  type SourceKind,
  type TransactionStatus,
  transactions,
} from '../db/tables/transactions.js';
import type { TenantTx } from '../db/with-tenant-tx.js';

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

/**
 * Filter set for `listTransactions`. Each field is independent and AND'd
 * into the WHERE clause per ADR 0014.
 *
 * Filters are header-level only — leg-level filters (by account, by
 * party, by tag predicate) live on the leg repository
 * (`transaction-leg-repository.ts`). Composing both header and leg
 * filters in one method would force a join with cursor implications
 * the listing API can't cleanly express; callers wanting "transactions
 * touching account X" hydrate from `listTransactionLegsByAccount` and
 * fetch the parents.
 *
 * `status` is multi-value (`IN (...)`), mirroring the Period precedent.
 *
 * No `includeInactive`: Transactions don't have `is_active` (ADR 0009
 * carve-out). Listings show every status.
 */
export type TransactionListFilters = {
  legalEntityId?: LegalEntityId;
  effectiveDateAfter?: Date;
  effectiveDateBefore?: Date;
  sourceKind?: SourceKind;
  status?: readonly TransactionStatus[];
};

/**
 * Cursor for forward pagination. Composite `(effective_date, id)` —
 * effective_date is the natural ordering of an accounting ledger,
 * id is the disambiguator. Mirrors the Period cursor shape.
 *
 * `effectiveDate` is the canonical ISO calendar-date string
 * (`YYYY-MM-DD`); the route layer encodes/decodes via base64url JSON
 * per ADR 0014.
 */
export type TransactionCursor = {
  effectiveDate: string;
  id: TransactionId;
};

export type TransactionPage = {
  transactions: readonly Transaction[];
  nextCursor: TransactionCursor | null;
};

/**
 * Fetch a Transaction by primary key under the active tenant context.
 * Returns `null` if no row exists or the row belongs to a different
 * tenant (RLS-filtered).
 */
export async function findTransactionById(
  tx: TenantTx,
  id: TransactionId,
): Promise<Transaction | null> {
  const rows = await tx.select().from(transactions).where(eq(transactions.id, id)).limit(1);
  const row = rows[0];
  return row ? rowToTransaction(row) : null;
}

/**
 * Fetch a Transaction by its human-readable identifier components:
 * `(legalEntityId, year, transactionNumber)`. Used by the read-side
 * "lookup by visible number" pattern (e.g., "show me 2026-001247").
 *
 * Returns `null` if the combination doesn't exist for the active
 * tenant.
 */
export async function findTransactionByNumber(
  tx: TenantTx,
  legalEntityId: LegalEntityId,
  year: number,
  number: number,
): Promise<Transaction | null> {
  const rows = await tx
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.legalEntityId, legalEntityId),
        eq(transactions.yearOfEffectiveDate, year),
        eq(transactions.transactionNumber, number),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? rowToTransaction(row) : null;
}

/**
 * Fetch all legs for a given Transaction, ordered by `line_number`
 * ascending. Returns an empty array if the Transaction has no legs
 * yet (only possible mid-transaction before commit; the balance
 * trigger rejects single-leg or unbalanced commits).
 *
 * The `(transaction_id, line_number)` unique index drives the ORDER BY
 * efficiently; no additional index needed.
 */
export async function findTransactionLegsByTransactionId(
  tx: TenantTx,
  transactionId: TransactionId,
): Promise<readonly TransactionLeg[]> {
  const rows = await tx
    .select()
    .from(transactionLegs)
    .where(eq(transactionLegs.transactionId, transactionId))
    .orderBy(asc(transactionLegs.lineNumber));
  return rows.map(rowToTransactionLeg);
}

/**
 * Forward-paginated, filterable Transaction listing per ADR 0014.
 * Composite cursor `(effective_date, id)` — effective_date is the
 * natural ordering of an accounting ledger, id is the disambiguator.
 *
 * No `?search=` parameter: there's no human-readable text field on
 * Transaction beyond `description` (free text) that warrants substring
 * search at the listing level. If a real consumer needs description
 * search, we'd add the trigram index and the search clause; until
 * then, callers filter by date range / source kind / status.
 */
export async function listTransactions(
  tx: TenantTx,
  filters: TransactionListFilters,
  cursor: TransactionCursor | null,
  limit: number,
): Promise<TransactionPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listTransactions: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [];

  if (filters.legalEntityId !== undefined) {
    conditions.push(eq(transactions.legalEntityId, filters.legalEntityId));
  }
  if (filters.effectiveDateAfter !== undefined) {
    conditions.push(gte(transactions.effectiveDate, filters.effectiveDateAfter));
  }
  if (filters.effectiveDateBefore !== undefined) {
    conditions.push(lte(transactions.effectiveDate, filters.effectiveDateBefore));
  }
  if (filters.sourceKind !== undefined) {
    conditions.push(eq(transactions.sourceKind, filters.sourceKind));
  }
  if (filters.status !== undefined && filters.status.length > 0) {
    conditions.push(inArray(transactions.status, filters.status as TransactionStatus[]));
  }
  if (cursor !== null) {
    // Cursor compares against (effective_date, id) row-value. The cursor's
    // `effectiveDate` is the ISO-date string; postgres promotes the
    // literal to date for comparison. Mirrors the Period cursor pattern.
    conditions.push(
      sql`(${transactions.effectiveDate}, ${transactions.id}) > (${cursor.effectiveDate}::date, ${cursor.id})`,
    );
  }

  const rows = await tx
    .select()
    .from(transactions)
    .where(and(...conditions))
    .orderBy(asc(transactions.effectiveDate), asc(transactions.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToTransaction);

  if (!hasMore) {
    return { transactions: hydrated, nextCursor: null };
  }
  const lastRow = pageRows[pageRows.length - 1];
  if (!lastRow) {
    return { transactions: hydrated, nextCursor: null };
  }
  return {
    transactions: hydrated,
    nextCursor: {
      effectiveDate: dateToIsoDateString(lastRow.effectiveDate),
      id: lastRow.id,
    },
  };
}

/**
 * Format a JS `Date` as the canonical `YYYY-MM-DD` representation used
 * for date columns and cursors. Drizzle's `date(..., { mode: 'date' })`
 * driver returns Date instances at UTC midnight, so `toISOString()`
 * always begins with the wall-clock calendar date. Mirrors the
 * Period repository's helper.
 */
function dateToIsoDateString(d: Date): string {
  return d.toISOString().slice(0, 10);
}
