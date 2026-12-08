import { isOk, match } from '@bi/core';
import { withTenantTx } from '@bi/db';
import { type TillSettings, findTillSettings, setTillSettings } from '@bi/till';
import type { FastifyInstance } from 'fastify';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { parseTillSettingsBody } from '../../validation/till/settings.js';
import { TILL_BASE_PATH, type TillRouteContext, replyWithUnitError } from './context.js';

/**
 * The till's settings for a business unit: the four ledger accounts a
 * sale is posted to, and optionally the two that cash movements need
 * (docs/modules/till.md, "TillSettings").
 *
 *   GET .../till/settings    404 until the till is set up for the unit
 *   PUT .../till/settings    the four accounts of a sale, and
 *                            `safeAccountId` / `paidOutAccountId` if
 *                            wanted; creates or replaces, so the two
 *                            are cleared when left out
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body or account id
 *   404 - no settings yet (GET); an account that is not in the unit's
 *         company (PUT)
 *   409 - an account that is inactive, not postable or of the wrong
 *         type for its role; or the business unit itself is inactive
 */
const PATH = `${TILL_BASE_PATH}/settings`;

export function registerTillSettingsRoutes(app: FastifyInstance, ctx: TillRouteContext): void {
  const preHandler = ctx.guard;

  app.get(PATH, { preHandler }, async (request, reply) => {
    const unit = guardedBusinessUnit(request);
    const settings = await withTenantTx(ctx.userDb, (tx) => findTillSettings(tx, unit.id));
    if (settings === null) {
      return reply.code(404).send({ error: 'till_settings_not_found' });
    }
    return reply.code(200).send(serializeTillSettings(settings));
  });

  app.put(PATH, { preHandler }, async (request, reply) => {
    const body = parseTillSettingsBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidAccountId':
          return reply
            .code(400)
            .send({ error: 'invalid_account_id', field: e.field, details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);

    const result = await setTillSettings(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      ...body.value,
    });
    return match(result, {
      ok: (settings) => reply.code(200).send(serializeTillSettings(settings)),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessUnitNotFound':
          case 'BusinessUnitInactive':
            return replyWithUnitError(reply, e);
          case 'TillAccountNotFound':
            return reply.code(404).send({ error: 'till_account_not_found', ...e });
          case 'TillAccountInactive':
          case 'TillAccountNotPostable':
          case 'TillAccountWrongType':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });
}

function serializeTillSettings(settings: TillSettings): Record<string, unknown> {
  return {
    businessUnitId: settings.businessUnitId,
    legalEntityId: settings.legalEntityId,
    revenueAccountId: settings.revenueAccountId,
    vatAccountId: settings.vatAccountId,
    consumptionTaxAccountId: settings.consumptionTaxAccountId,
    cardReceivablesAccountId: settings.cardReceivablesAccountId,
    // For cash movements; null until someone sets them.
    safeAccountId: settings.safeAccountId,
    paidOutAccountId: settings.paidOutAccountId,
    createdAt: settings.createdAt.toISOString(),
    updatedAt: settings.updatedAt.toISOString(),
  };
}
