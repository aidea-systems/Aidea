import { type LegalEntityId, type Money, money } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { parseCurrencyFromDb } from '../../domain/currency.js';
import { assertCalendarDate } from '../../domain/transaction.js';
import { accounts } from '../db/tables/accounts.js';
import { transactionLegs } from '../db/tables/transaction-legs.js';
import { transactions } from '../db/tables/transactions.js';

/** How the date range is cut into periods. */
export const LEDGER_SUMMARY_GRANULARITIES = ['day', 'month'] as const;
export type LedgerSummaryGranularity = (typeof LEDGER_SUMMARY_GRANULARITIES)[number];

/**
 * `from` and `to` are calendar dates (UTC midnight), both inclusive.
 * `tagKey` is the leg tag to group by, e.g. `org.unit_id`.
 * `legalEntityId` narrows to one legal entity; without it every legal
 * entity of the tenant is included.
 */
export type RevenueAndExpensesQuery = {
  from: Date;
  to: Date;
  granularity: LedgerSummaryGranularity;
  tagKey: string;
  legalEntityId?: LegalEntityId;
};

/**
 * One group: a legal entity, a tag value, a period and a currency.
 *
 * `tagValue` is `null` for legs that do not carry the tag. `period` is
 * `YYYY-MM-DD`: the day itself, or the first day of the month. The
 * currency is on the two `Money` values, which always share it.
 */
export type RevenueAndExpensesRow = {
  readonly legalEntityId: LegalEntityId;
  readonly tagValue: string | null;
  readonly period: string;
  readonly revenue: Money;
  readonly expenses: Money;
};

/**
 * Revenue and expenses from the ledger, grouped by legal entity, by the
 * value of one tag, by period and by currency. Definitions in
 * docs/domain-model.md, "Revenue and expenses by tag":
 *
 *   revenue  = credits − debits on legs of revenue accounts
 *   expenses = debits − credits on legs of expense accounts
 *
 * Legs on other account types are ignored, which is what keeps tax out
 * of revenue. Reversals count on their own effective date. Amounts are
 * never added across currencies.
 *
 * Only groups that have at least one revenue or expense leg are
 * returned; a group whose legs cancel out is returned with zeros.
 * Ordered by period, legal entity, tag value.
 *
 * Runs under the caller's tenant transaction, so RLS limits it to the
 * tenant on all three tables it reads.
 *
 * GROUP BY and ORDER BY use the positions of the select list rather
 * than repeating the expressions: the tag expression carries a bind
 * parameter, and Postgres does not treat two occurrences of it as the
 * same expression.
 */
export async function summarizeRevenueAndExpenses(
  tx: TenantTx,
  query: RevenueAndExpensesQuery,
): Promise<readonly RevenueAndExpensesRow[]> {
  assertCalendarDate(query.from, 'summarizeRevenueAndExpenses');
  assertCalendarDate(query.to, 'summarizeRevenueAndExpenses');
  if (query.from.getTime() > query.to.getTime()) {
    throw new Error('summarizeRevenueAndExpenses: `from` is after `to`');
  }

  const period =
    query.granularity === 'day'
      ? sql<string>`to_char(${transactions.effectiveDate}, 'YYYY-MM-DD')`
      : sql<string>`to_char(date_trunc('month', ${transactions.effectiveDate}), 'YYYY-MM-DD')`;

  // Signed so that the natural side of each account type is positive.
  // sum() over bigint is numeric in Postgres; it travels as text and
  // becomes a bigint here, never a JS number.
  const revenue = sql<string>`coalesce(sum(
    case when ${accounts.accountType} = 'revenue' then
      case when ${transactionLegs.direction} = 'credit'
        then ${transactionLegs.amount} else -${transactionLegs.amount} end
    else 0 end
  ), 0)::text`;
  const expenses = sql<string>`coalesce(sum(
    case when ${accounts.accountType} = 'expense' then
      case when ${transactionLegs.direction} = 'debit'
        then ${transactionLegs.amount} else -${transactionLegs.amount} end
    else 0 end
  ), 0)::text`;

  const conditions: SQL[] = [
    inArray(accounts.accountType, ['revenue', 'expense']),
    gte(transactions.effectiveDate, query.from),
    lte(transactions.effectiveDate, query.to),
  ];
  if (query.legalEntityId !== undefined) {
    conditions.push(eq(transactions.legalEntityId, query.legalEntityId));
  }

  const rows = await tx
    .select({
      legalEntityId: transactions.legalEntityId, // 1
      currency: transactions.currency, // 2
      tagValue: sql<string | null>`${transactionLegs.tags} ->> ${query.tagKey}`, // 3
      period, // 4
      revenue,
      expenses,
    })
    .from(transactionLegs)
    .innerJoin(transactions, eq(transactions.id, transactionLegs.transactionId))
    .innerJoin(accounts, eq(accounts.id, transactionLegs.accountId))
    .where(and(...conditions))
    .groupBy(sql`1`, sql`2`, sql`3`, sql`4`)
    .orderBy(sql`4`, sql`1`, sql`3`, sql`2`);

  return rows.map((row) => {
    const currency = parseCurrencyFromDb(row.currency, 'transactions.currency', row.legalEntityId);
    return {
      legalEntityId: row.legalEntityId,
      tagValue: row.tagValue,
      period: row.period,
      revenue: money(BigInt(row.revenue), currency),
      expenses: money(BigInt(row.expenses), currency),
    };
  });
}
