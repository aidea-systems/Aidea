import { readRoomNights } from '@bi/accommodation';
import { isOk } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { dateToIsoDateString, summarizeRevenueAndExpenses } from '@bi/financial';
import { businessUnitLookup } from '@bi/org';
import type { FastifyPluginAsync } from 'fastify';
import { mayAtCompany, mayAtUnit } from '../../access.js';
import { callerAccess } from '../lib/access-guard.js';
import {
  BUSINESS_UNIT_TAG,
  type OverviewAmounts,
  type OverviewLine,
  buildOverview,
  enumeratePeriods,
} from '../lib/build-overview.js';
import { listAllBusinessUnits } from '../lib/list-all-business-units.js';
import { bigintToSafeNumber } from '../serialize/bigint.js';
import { parseOverviewQuery } from '../validation/overview.js';

/**
 * The owner's overview. See docs/architecture.md, "The owner's
 * overview", and docs/domain-model.md, "Revenue and expenses by tag".
 *
 *   GET /v1/overview?from=YYYY-MM-DD&to=YYYY-MM-DD&granularity=day|month
 *                    [&legalEntityId=...]
 *
 * This route belongs to no module. It reads from three of them, `org`
 * for the business units, `financial` for the figures and
 * `accommodation` for a hotel's room nights, which only the composition
 * root may do.
 *
 * The answer:
 *   - `periods`: every period start in the range, so a client can draw
 *     an axis without date arithmetic.
 *   - `businessUnits`: one line per business unit, sorted by name.
 *     Every active unit is there, with empty figures if nothing was
 *     posted; an inactive one only if it has figures. An outlet is a
 *     line of its own and names the unit it is inside in
 *     `parentUnitId`; its figures are not added to that unit's line.
 *   - `unassigned`: per legal entity, what was posted without a
 *     business unit.
 *   - `totals`: everything added up.
 *
 * A venue's line also carries `roomNights`, `{ stayed, available }`
 * over the whole range, for a venue that has rooms, and `null` for one
 * that has none (docs/modules/accommodation.md, "Room nights"). Their
 * ratio is what the group view shows as a hotel's utilization.
 *
 * Only what the caller's figures reach is in the answer, and in its
 * totals (ADR 0026): the lines of the venues they reach, and a
 * company's unassigned figures only for a caller who reaches the
 * company as a whole.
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
  /** What "tonight" is for a guest still in the house. */
  clock: () => Date;
}

export const overviewRoutes: FastifyPluginAsync<OverviewRoutesOptions> = async (app, opts) => {
  app.get('/v1/overview', async (request, reply) => {
    const access = callerAccess(request);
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

    const { units, rows, roomNights } = await withTenantTx(opts.userDb, async (tx) => ({
      units: await listAllBusinessUnits(tx, legalEntityId),
      rows: await summarizeRevenueAndExpenses(tx, {
        from,
        to,
        granularity,
        tagKey: BUSINESS_UNIT_TAG,
        ...(legalEntityId === null ? {} : { legalEntityId }),
      }),
      roomNights: await readRoomNights(
        tx,
        { clock: opts.clock, businessUnits: businessUnitLookup },
        { from, to },
      ),
    }));

    const overview = buildOverview(units, rows, enumeratePeriods(from, to, granularity), {
      unit: (unit) => mayAtUnit(access, 'figures.read', unit),
      company: (id) => mayAtCompany(access, 'figures.read', id),
    });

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
          industry: line.businessUnit.industry,
          parentUnitId: line.businessUnit.parentUnitId,
          isActive: line.businessUnit.isActive,
        },
        ...serializeLine(line),
        roomNights: roomNights.get(line.businessUnit.id) ?? null,
      })),
      unassigned: overview.unassigned.map((line) => ({
        legalEntityId: line.legalEntityId,
        ...serializeLine(line),
      })),
      totals: overview.totals.map(serializeAmounts),
    });
  });
};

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
