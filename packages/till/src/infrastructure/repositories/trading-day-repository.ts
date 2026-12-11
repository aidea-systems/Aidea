import { type BusinessUnitId, type TimeZone, isOk, parseCurrency } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { sql } from 'drizzle-orm';
import type { TradingDayRow } from '../../domain/trading-day.js';
import { receiptLines } from '../db/tables/receipt-lines.js';
import { receipts } from '../db/tables/receipts.js';

export type TradingDayQuery = {
  businessUnitId: BusinessUnitId;
  /** The unit's current business day and the one seven days earlier, at UTC midnight. */
  businessDate: Date;
  comparableDate: Date;
  /** The moment the figures are of. */
  asOf: Date;
  timeZone: TimeZone;
};

const isoDate = (date: Date): string => date.toISOString().slice(0, 10);

/**
 * What the receipts of a unit's two business days add up to, per day,
 * currency and local clock hour (docs/modules/till.md, "The trading
 * day"). Cancellations count with their negative amounts where they
 * were made.
 *
 * `soFar` is true for every row of today, and on the earlier day for
 * receipts issued up to the same local clock time seven calendar days
 * before `asOf`. The comparison is made in the unit's local time, so a
 * week with a daylight-saving change in it still compares like with
 * like.
 *
 * Raw SQL: `at time zone`, `filter` and grouping by expressions that
 * carry bind parameters, which is why the GROUP BY names select-list
 * positions. Sums cross the driver as text and become `bigint` here.
 * Uses `receipts_tenant_unit_business_date_idx`.
 */
export async function readTradingDayRows(
  tx: TenantTx,
  query: TradingDayQuery,
): Promise<TradingDayRow[]> {
  const today = isoDate(query.businessDate);
  const comparable = isoDate(query.comparableDate);
  const asOf = query.asOf.toISOString();
  const zone: string = query.timeZone;

  const rows = await tx.execute(sql`
    select
      case when ${receipts.businessDate} = ${today}::date then 'today' else 'comparable' end as day,
      ${receipts.currency} as currency,
      extract(hour from ${receipts.issuedAt} at time zone ${zone})::int as hour,
      (
        ${receipts.businessDate} = ${today}::date
        or (${receipts.issuedAt} at time zone ${zone})
           <= (${asOf}::timestamptz at time zone ${zone}) - interval '7 days'
      ) as so_far,
      sum(${receipts.totalNet})::text as sales,
      (
        count(*) filter (where ${receipts.kind} = 'sale')
        - count(*) filter (where ${receipts.kind} = 'cancellation')
      )::int as transactions,
      coalesce(sum((
        select sum(${receiptLines.quantity})
        from ${receiptLines}
        where ${receiptLines.receiptId} = ${receipts.id}
          -- A pass-through amount is on the receipt and is nothing sold.
          and ${receiptLines.passThroughAccountId} is null
      )), 0)::int as items
    from ${receipts}
    where ${receipts.businessUnitId} = ${query.businessUnitId}
      and ${receipts.businessDate} in (${today}::date, ${comparable}::date)
    group by 1, 2, 3, 4
    order by 1, 2, 3, 4
  `);

  return rows.map((row) => {
    const currency = parseCurrency(String(row.currency));
    if (!isOk(currency)) {
      // receipts_currency_check says it is one.
      throw new Error(`readTradingDayRows: ${String(row.currency)} is not a currency`);
    }
    const day = String(row.day);
    if (day !== 'today' && day !== 'comparable') {
      throw new Error(`readTradingDayRows: unexpected day ${day}`);
    }
    return {
      day,
      currency: currency.value,
      hour: Number(row.hour),
      soFar: row.so_far === true,
      sales: BigInt(String(row.sales)),
      transactions: Number(row.transactions),
      items: Number(row.items),
    };
  });
}
