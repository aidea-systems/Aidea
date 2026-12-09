import { withTenantTx } from '@bi/db';
import { ARTICLE_SALES_MAX_DAYS, readArticleSales } from '@bi/till';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { bigintToSafeNumber } from '../../serialize/bigint.js';
import { isoDateString } from '../../validation/iso-date.js';
import { TILL_BASE_PATH, type TillRouteContext } from './context.js';

/**
 * Sales by article (docs/modules/till.md, "Sales by article"):
 *
 *   GET .../till/article-sales?from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * For every article with a receipt line on a business date in the
 * range, both ends included: `quantity` (pieces; a cancellation's are
 * negative) and `sales` (whole minor units of `currency`, without VAT
 * and consumption tax). Most sold first. An article that sold nothing
 * in the range is not listed.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - `invalid_query`: a date missing or malformed;
 *         `invalid_range`: `from` after `to`, or more than 366 days
 */
const PATH = `${TILL_BASE_PATH}/article-sales`;
const DAY_MS = 24 * 60 * 60 * 1000;

const querySchema = z.object({ from: isoDateString, to: isoDateString });

export function registerArticleSalesRoutes(app: FastifyInstance, ctx: TillRouteContext): void {
  app.get(PATH, { preHandler: ctx.guard }, async (request, reply) => {
    const query = querySchema.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({ error: 'invalid_query', issues: query.error.issues });
    }
    const { from, to } = query.data;
    const days = (to.getTime() - from.getTime()) / DAY_MS + 1;
    if (days < 1 || days > ARTICLE_SALES_MAX_DAYS) {
      return reply.code(400).send({ error: 'invalid_range', maxDays: ARTICLE_SALES_MAX_DAYS });
    }
    const unit = guardedBusinessUnit(request);

    const sales = await withTenantTx(ctx.userDb, (tx) =>
      readArticleSales(tx, unit.id, { from, to }),
    );
    return reply.code(200).send({
      from: from.toISOString().slice(0, 10),
      to: to.toISOString().slice(0, 10),
      articles: sales.map((entry) => ({
        articleId: entry.articleId,
        currency: entry.currency,
        quantity: entry.quantity,
        sales: bigintToSafeNumber(entry.sales.amount, 'articles.sales'),
      })),
    });
  });
}
