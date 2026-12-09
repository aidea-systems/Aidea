import { type BusinessUnitId, type TimeZone, businessDateOf } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type TradingDay, buildTradingDay } from '../domain/trading-day.js';
import { readTradingDayRows } from '../infrastructure/repositories/trading-day-repository.js';
import type { TillDeps } from './till-deps.js';

const DAYS_BACK = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The local clock hour (0 to 23) of a moment in a time zone. */
function localHourOf(moment: Date, timeZone: TimeZone): number {
  const text = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    hourCycle: 'h23',
  }).format(moment);
  const hour = Number(text);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new Error(`localHourOf: could not read the hour from "${text}"`);
  }
  return hour;
}

/**
 * A business unit's trading day so far, beside the same weekday a week
 * earlier (docs/modules/till.md, "The trading day"). Read-only; runs on
 * the caller's transaction. The moment is the till's clock, never a
 * caller's.
 *
 * `null` when the unit does not exist in the tenant. A unit that is no
 * longer active can still be read: its receipts are still its receipts.
 */
export async function readTradingDay(
  tx: TenantTx,
  deps: Pick<TillDeps, 'businessUnits' | 'clock'>,
  businessUnitId: BusinessUnitId,
): Promise<TradingDay | null> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return null;

  const asOf = deps.clock();
  const businessDate = businessDateOf(asOf, unit.timeZone, unit.businessDayStartHour);
  // Both are calendar dates at UTC midnight, so seven days are seven days.
  const comparableDate = new Date(businessDate.getTime() - DAYS_BACK * DAY_MS);

  const rows = await readTradingDayRows(tx, {
    businessUnitId,
    businessDate,
    comparableDate,
    asOf,
    timeZone: unit.timeZone,
  });
  return buildTradingDay({
    businessDate,
    comparableDate,
    asOf,
    currentHour: localHourOf(asOf, unit.timeZone),
    dayStartHour: unit.businessDayStartHour,
    rows,
  });
}
