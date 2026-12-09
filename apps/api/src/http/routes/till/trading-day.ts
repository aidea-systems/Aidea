import { withTenantTx } from '@bi/db';
import { type TradingDay, type TradingFigures, readTradingDay } from '@bi/till';
import type { FastifyInstance } from 'fastify';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { bigintToSafeNumber } from '../../serialize/bigint.js';
import { TILL_BASE_PATH, type TillRouteContext } from './context.js';

/**
 * A business unit's trading day (docs/modules/till.md, "The trading
 * day"):
 *
 *   GET .../till/trading-day
 *
 * What the unit has sold so far on its current business day, beside the
 * same weekday a week earlier up to the same local clock time, and both
 * days hour by hour. No parameters: the moment is the server's.
 *
 * `currencies` has one entry per currency with a receipt on either day:
 * normally one, none for a venue that has sold nothing on both. In each:
 *
 *   - `sales` is whole minor units of that currency, without VAT and
 *     without consumption tax; a cancellation counts as a negative where
 *     it was made.
 *   - `transactions` is sales issued less cancellations issued.
 *   - `items` is pieces sold.
 *   - `hours` runs in the order of the business day; `reached` is false
 *     for an hour of today that has not begun.
 *
 * Status codes: only the guard's own 400 / 404 / 403.
 */
const PATH = `${TILL_BASE_PATH}/trading-day`;

export function registerTradingDayRoutes(app: FastifyInstance, ctx: TillRouteContext): void {
  app.get(PATH, { preHandler: ctx.guard }, async (request, reply) => {
    const unit = guardedBusinessUnit(request);
    const trading = await withTenantTx(ctx.userDb, (tx) => readTradingDay(tx, ctx.deps, unit.id));
    if (trading === null) {
      // The guard found the unit a moment ago.
      return reply.code(404).send({ error: 'business_unit_not_found' });
    }
    return reply.code(200).send(serializeTradingDay(trading));
  });
}

function serializeFigures(figures: TradingFigures, field: string): Record<string, unknown> {
  return {
    sales: bigintToSafeNumber(figures.sales.amount, `${field}.sales`),
    transactions: figures.transactions,
    items: figures.items,
  };
}

function serializeTradingDay(trading: TradingDay): Record<string, unknown> {
  return {
    businessDate: trading.businessDate.toISOString().slice(0, 10),
    comparableDate: trading.comparableDate.toISOString().slice(0, 10),
    asOf: trading.asOf.toISOString(),
    currencies: trading.currencies.map((entry) => ({
      currency: entry.currency,
      today: serializeFigures(entry.today, 'today'),
      comparableSoFar: serializeFigures(entry.comparableSoFar, 'comparableSoFar'),
      comparableWholeDay: serializeFigures(entry.comparableWholeDay, 'comparableWholeDay'),
      hours: entry.hours.map((hour) => ({
        hour: hour.hour,
        reached: hour.reached,
        today: serializeFigures(hour.today, 'hours.today'),
        comparable: serializeFigures(hour.comparable, 'hours.comparable'),
      })),
    })),
  };
}
