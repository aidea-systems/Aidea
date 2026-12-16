import type { BusinessUnitId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SalesOverTime, buildSalesOverTime } from '../domain/sales-over-time.js';
import { readSalesOverTimeRows } from '../infrastructure/repositories/sales-over-time-repository.js';
import type { TillDeps } from './till-deps.js';

/** The longest range a caller may ask for, in days. */
export const SALES_OVER_TIME_MAX_DAYS = 366;

/**
 * A business unit's sales per business date and local hour over a range
 * of business dates, both ends included (docs/modules/till.md, "Sales
 * over time"). Read-only; runs on the caller's transaction. The range is
 * the caller's to bound; the HTTP stage holds it to
 * `SALES_OVER_TIME_MAX_DAYS`.
 *
 * `null` when the unit does not exist in the tenant. A unit that is no
 * longer active can still be read: its receipts are still its receipts.
 */
export async function readSalesOverTime(
  tx: TenantTx,
  deps: Pick<TillDeps, 'businessUnits'>,
  businessUnitId: BusinessUnitId,
  range: { from: Date; to: Date },
): Promise<SalesOverTime | null> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return null;
  const rows = await readSalesOverTimeRows(tx, {
    businessUnitId,
    from: range.from,
    to: range.to,
    timeZone: unit.timeZone,
  });
  return buildSalesOverTime(unit.businessDayStartHour, rows);
}
