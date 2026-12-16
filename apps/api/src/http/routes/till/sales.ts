import { withTenantTx } from '@bi/db';
import { SALES_OVER_TIME_MAX_DAYS, type SalesOverTime, readSalesOverTime } from '@bi/till';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { bigintToSafeNumber } from '../../serialize/bigint.js';
import { isoDateString } from '../../validation/iso-date.js';
import { TILL_BASE_PATH, type TillRouteContext } from './context.js';

/**
 * Sales over time (docs/modules/till.md, "Sales over time"):
 *
 *   GET .../till/sales?from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * Over the business dates of the range, both ends included: `days`, one
 * per date and currency with receipts (`sales` in whole minor units
 * without VAT and consumption tax, `transactions`, `items`), and
 * `hours`, one per date, currency and local clock hour with receipts
 * (`sales`, `transactions`, `items`). Cancellations are negative where they were made.
 * `dayStartHour` is the hour the venue's business day starts at.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - `invalid_query`: a date missing or malformed;
 *         `invalid_range`: `from` after `to`, or more than 366 days
 */
const PATH = `${TILL_BASE_PATH}/sales`;
const DAY_MS = 24 * 60 * 60 * 1000;

const querySchema = z.object({ from: isoDateString, to: isoDateString });
const isoDate = (date: Date): string => date.toISOString().slice(0, 10);

export function registerSalesRoutes(app: FastifyInstance, ctx: TillRouteContext): void {
  app.get(PATH, { preHandler: ctx.guard }, async (request, reply) => {
    const query = querySchema.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({ error: 'invalid_query', issues: query.error.issues });
    }
    const { from, to } = query.data;
    const days = (to.getTime() - from.getTime()) / DAY_MS + 1;
    if (days < 1 || days > SALES_OVER_TIME_MAX_DAYS) {
      return reply.code(400).send({ error: 'invalid_range', maxDays: SALES_OVER_TIME_MAX_DAYS });
    }
    const unit = guardedBusinessUnit(request);

    const sales = await withTenantTx(ctx.userDb, (tx) =>
      readSalesOverTime(tx, ctx.deps, unit.id, { from, to }),
    );
    if (sales === null) {
      // The guard found the unit a moment ago.
      return reply.code(404).send({ error: 'business_unit_not_found' });
    }
    return reply.code(200).send(serializeSales(sales, from, to));
  });
}

function serializeSales(sales: SalesOverTime, from: Date, to: Date): Record<string, unknown> {
  return {
    from: isoDate(from),
    to: isoDate(to),
    dayStartHour: sales.dayStartHour,
    days: sales.days.map((entry) => ({
      businessDate: isoDate(entry.businessDate),
      currency: entry.currency,
      sales: bigintToSafeNumber(entry.sales.amount, 'days.sales'),
      transactions: entry.transactions,
      items: entry.items,
    })),
    hours: sales.hours.map((entry) => ({
      businessDate: isoDate(entry.businessDate),
      hour: entry.hour,
      currency: entry.currency,
      sales: bigintToSafeNumber(entry.sales.amount, 'hours.sales'),
      transactions: entry.transactions,
      items: entry.items,
    })),
  };
}
