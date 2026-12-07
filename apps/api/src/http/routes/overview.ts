import { type LegalEntityId, isOk } from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { dateToIsoDateString, summarizeRevenueAndExpenses } from '@bi/financial';
import {
  type BusinessUnit,
  type BusinessUnitCursor,
  type BusinessUnitListFilters,
  MAX_LIST_LIMIT,
  listBusinessUnits,
} from '@bi/org';
import type { FastifyPluginAsync } from 'fastify';
import {
  BUSINESS_UNIT_TAG,
  type OverviewAmounts,
  type OverviewLine,
  buildOverview,
  enumeratePeriods,
} from '../lib/build-overview.js';
import { bigintToSafeNumber } from '../serialize/bigint.js';
import { parseOverviewQuery } from '../validation/overview.js';

/**
 * The owner's overview. See docs/architecture.md, "The owner's
 * overview", and docs/domain-model.md, "Revenue and expenses by tag".
 *
 *   GET /v1/overview?from=YYYY-MM-DD&to=YYYY-MM-DD&granularity=day|month
 *                    [&legalEntityId=...]
 *
 * This route belongs to no module. It is the one place that reads from
 * two of them, `org` for the business units and `financial` for the
 * figures, which only the composition root may do.
 *
 * The answer:
 *   - `periods`: every period start in the range, so a client can draw
 *     an axis without date arithmetic.
 *   - `businessUnits`: one line per business unit, sorted by name.
 *     Every active unit is there, with empty figures if nothing was
 *     posted; an inactive one only if it has figures.
 *   - `unassigned`: per legal entity, what was posted without a
 *     business unit.
 *   - `totals`: everything added up.
 *
 * Figures are revenue and expenses without tax, as integer minor units,
 * one entry per currency; `result` is revenue minus expenses. A line's
 * `periods` lists only periods with figures; an absent period is zero.
 *
 * Status codes: 400 for a malformed query, `from` after `to`, or a
 * range longer than a year of days or ten years of months.
 */
export interface OverviewRoutesOptions {
  userDb: Database;
}

export const overviewRoutes: FastifyPluginAsync<OverviewRoutesOptions> = async (app, opts) => {
  app.get('/v1/overview', async (request, reply) => {
    const parsed = parseOverviewQuery(request.query);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidQuery':
          return reply.code(400).send({ error: 'invalid_query', issues: e.issues });
        case 'InvalidLegalEntityId':
          return reply.code(400).send({ error: 'invalid_legal_entity_id', details: e.details });
        case 'FromAfterTo':
          return reply.code(400).send({ error: 'invalid_range', reason: 'from_after_to' });
        case 'RangeTooLong':
          return reply
            .code(400)
            .send({ error: 'invalid_range', reason: 'too_long', days: e.days, maxDays: e.maxDays });
      }
    }
    const { from, to, granularity, legalEntityId } = parsed.value;

    const { units, rows } = await withTenantTx(opts.userDb, async (tx) => ({
      units: await listAllBusinessUnits(tx, legalEntityId),
      rows: await summarizeRevenueAndExpenses(tx, {
        from,
        to,
        granularity,
        tagKey: BUSINESS_UNIT_TAG,
        ...(legalEntityId === null ? {} : { legalEntityId }),
      }),
    }));

    const overview = buildOverview(units, rows, enumeratePeriods(from, to, granularity));

    return reply.code(200).send({
      from: dateToIsoDateString(from),
      to: dateToIsoDateString(to),
      granularity,
      legalEntityId,
      periods: overview.periods,
      businessUnits: overview.businessUnits.map((line) => ({
        businessUnit: {
          id: line.businessUnit.id,
          name: line.businessUnit.name,
          legalEntityId: line.businessUnit.legalEntityId,
          isActive: line.businessUnit.isActive,
        },
        ...serializeLine(line),
      })),
      unassigned: overview.unassigned.map((line) => ({
        legalEntityId: line.legalEntityId,
        ...serializeLine(line),
      })),
      totals: overview.totals.map(serializeAmounts),
    });
  });
};

/**
 * Every business unit of the tenant (or of one legal entity), active or
 * not. The list is paged; a tenant has a handful of units, so this is
 * normally one query.
 */
async function listAllBusinessUnits(
  tx: TenantTx,
  legalEntityId: LegalEntityId | null,
): Promise<BusinessUnit[]> {
  const filters: BusinessUnitListFilters = { includeInactive: true };
  if (legalEntityId !== null) filters.legalEntityId = legalEntityId;

  const all: BusinessUnit[] = [];
  let cursor: BusinessUnitCursor | null = null;
  do {
    const page = await listBusinessUnits(tx, filters, cursor, MAX_LIST_LIMIT);
    all.push(...page.businessUnits);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return all;
}

function serializeAmounts(amounts: OverviewAmounts): Record<string, unknown> {
  return {
    currency: amounts.revenue.currency,
    revenue: bigintToSafeNumber(amounts.revenue.amount, 'revenue'),
    expenses: bigintToSafeNumber(amounts.expenses.amount, 'expenses'),
    result: bigintToSafeNumber(amounts.result.amount, 'result'),
  };
}

function serializeLine(line: OverviewLine): Record<string, unknown> {
  return {
    totals: line.totals.map(serializeAmounts),
    periods: line.periods.map((p) => ({ period: p.period, ...serializeAmounts(p) })),
  };
}
