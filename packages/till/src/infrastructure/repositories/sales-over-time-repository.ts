import { type BusinessUnitId, type TimeZone, isOk, parseCurrency } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { sql } from 'drizzle-orm';
import type { SalesOverTimeRow } from '../../domain/sales-over-time.js';
import { receiptLines } from '../db/tables/receipt-lines.js';
import { receipts } from '../db/tables/receipts.js';

export type SalesOverTimeQuery = {
  businessUnitId: BusinessUnitId;
  /** Business dates at UTC midnight, both ends included. */
  from: Date;
  to: Date;
  timeZone: TimeZone;
};

const isoDate = (date: Date): string => date.toISOString().slice(0, 10);

/**
 * What the receipts of a unit add up to per business date, currency and
 * local clock hour over a range of business dates (docs/modules/till.md,
 * "Sales over time"). Cancellations count with their negative amounts
 * where they were made.
 *
 * Raw SQL: `at time zone`, `filter` and grouping by an expression that
 * carries a bind parameter, which is why the GROUP BY names select-list
 * positions. Sums cross the driver as text and become `bigint` here.
 * Uses `receipts_tenant_unit_business_date_idx`.
 */
export async function readSalesOverTimeRows(
  tx: TenantTx,
  query: SalesOverTimeQuery,
): Promise<SalesOverTimeRow[]> {
  const zone: string = query.timeZone;
  const rows = await tx.execute(sql`
    select
      to_char(${receipts.businessDate}, 'YYYY-MM-DD') as business_date,
      ${receipts.currency} as currency,
      extract(hour from ${receipts.issuedAt} at time zone ${zone})::int as hour,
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
      and ${receipts.businessDate} between ${isoDate(query.from)}::date and ${isoDate(query.to)}::date
    group by 1, 2, 3
    order by 1, 2, 3
  `);

  return rows.map((row) => {
    const currency = parseCurrency(String(row.currency));
    if (!isOk(currency)) {
      // receipts_currency_check says it is one.
      throw new Error(`readSalesOverTimeRows: ${String(row.currency)} is not a currency`);
    }
    return {
      businessDate: new Date(`${String(row.business_date)}T00:00:00.000Z`),
      currency: currency.value,
      hour: Number(row.hour),
      sales: BigInt(String(row.sales)),
      transactions: Number(row.transactions),
      items: Number(row.items),
    };
  });
}
