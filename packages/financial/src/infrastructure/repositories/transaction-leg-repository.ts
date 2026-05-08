import type { AccountId, LegalEntityId, PartyId, TransactionLegId } from '@bi/core';
import { type SQL, and, asc, eq, sql } from 'drizzle-orm';
import { type TransactionLeg, rowToTransactionLeg } from '../../domain/transaction-leg.js';
import { transactionLegs } from '../db/tables/transaction-legs.js';
import type { TenantTx } from '../db/with-tenant-tx.js';

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

/**
 * Cursor for forward pagination over TransactionLeg listings.
 * Composite `(created_at, id)`. created_at is the closest-to-natural
 * ordering for legs (line_number is per-Transaction, not global; legs
 * across multiple transactions need a chronological ordering of when
 * they were posted). The `(tenant_id, ...)` indexes don't include
 * created_at, so the planner uses the relevant per-dimension index for
 * filtering and a sort step for ordering — acceptable at the leg
 * cardinalities Phase 2 customers will produce.
 */
export type TransactionLegCursor = {
  createdAt: string; // ISO timestamp string
  id: TransactionLegId;
};

export type TransactionLegPage = {
  legs: readonly TransactionLeg[];
  nextCursor: TransactionLegCursor | null;
};

/**
 * "Show me all legs posting to Account X, scoped to LE Y." Backed by
 * `transaction_legs_tenant_le_account_idx` for the WHERE clause; the
 * sort is on (created_at, id).
 *
 * Returns a `TransactionLegPage` per ADR 0014 cursor pagination rules.
 * Default limit is 50, max 200; a runtime guard rejects out-of-range.
 */
export async function listTransactionLegsByAccount(
  tx: TenantTx,
  legalEntityId: LegalEntityId,
  accountId: AccountId,
  cursor: TransactionLegCursor | null,
  limit: number,
): Promise<TransactionLegPage> {
  return runLegList(
    tx,
    [eq(transactionLegs.legalEntityId, legalEntityId), eq(transactionLegs.accountId, accountId)],
    cursor,
    limit,
    'listTransactionLegsByAccount',
  );
}

/**
 * "Show me all legs touching Party X, scoped to LE Y." Backed by the
 * partial index `transaction_legs_tenant_le_party_partial_idx` (only
 * indexes rows where party_id IS NOT NULL).
 */
export async function listTransactionLegsByParty(
  tx: TenantTx,
  legalEntityId: LegalEntityId,
  partyId: PartyId,
  cursor: TransactionLegCursor | null,
  limit: number,
): Promise<TransactionLegPage> {
  return runLegList(
    tx,
    [eq(transactionLegs.legalEntityId, legalEntityId), eq(transactionLegs.partyId, partyId)],
    cursor,
    limit,
    'listTransactionLegsByParty',
  );
}

/**
 * "Show me legs whose tags contain this jsonb predicate." LOB-module
 * integration point (e.g., `{ "coffee_shop.shop_id": "<uuid>" }`).
 * Uses the GIN index `transaction_legs_tags_gin_idx` via the `@>`
 * operator.
 *
 * `tagPredicate` is a JS object that the caller serializes mentally as
 * "all legs whose `tags` contain at minimum these key→value pairs."
 * Empty object matches every row (don't pass that — too broad to be
 * useful). The repository doesn't reject empty predicates; the caller
 * is expected to filter intentionally.
 */
export async function listTransactionLegsByTags(
  tx: TenantTx,
  tagPredicate: Record<string, unknown>,
  cursor: TransactionLegCursor | null,
  limit: number,
): Promise<TransactionLegPage> {
  // postgres-js parameterizes the jsonb operand; the index supports
  // `tags @> $1::jsonb`.
  return runLegList(
    tx,
    [sql`${transactionLegs.tags} @> ${JSON.stringify(tagPredicate)}::jsonb`],
    cursor,
    limit,
    'listTransactionLegsByTags',
  );
}

async function runLegList(
  tx: TenantTx,
  baseConditions: ReadonlyArray<SQL>,
  cursor: TransactionLegCursor | null,
  limit: number,
  caller: string,
): Promise<TransactionLegPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`${caller}: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }
  const conditions: SQL[] = [...baseConditions];
  if (cursor !== null) {
    // Cursor compares against (created_at, id) row-value. created_at is
    // ISO-string at this layer; postgres promotes the literal to
    // timestamptz for the comparison.
    conditions.push(
      sql`(${transactionLegs.createdAt}, ${transactionLegs.id}) > (${cursor.createdAt}::timestamptz, ${cursor.id})`,
    );
  }

  const rows = await tx
    .select()
    .from(transactionLegs)
    .where(and(...conditions))
    .orderBy(asc(transactionLegs.createdAt), asc(transactionLegs.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToTransactionLeg);

  if (!hasMore) {
    return { legs: hydrated, nextCursor: null };
  }
  const lastRow = pageRows[pageRows.length - 1];
  if (!lastRow) {
    return { legs: hydrated, nextCursor: null };
  }
  return {
    legs: hydrated,
    nextCursor: {
      createdAt: lastRow.createdAt.toISOString(),
      id: lastRow.id,
    },
  };
}
