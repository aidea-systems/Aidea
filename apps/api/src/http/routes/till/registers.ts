import { type BusinessUnitId, type TillRegisterId, isOk, match } from '@bi/core';
import { withTenantTx } from '@bi/db';
import {
  type TillRegisterDetails,
  attachTillRegister,
  deactivateTillRegister,
  describeTillRegisters,
  reactivateTillRegister,
  setRegisterFirstNumber,
} from '@bi/till';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { parseLifecycleBody } from '../../validation/lifecycle.js';
import {
  parseAttachTillRegisterBody,
  parseFirstNumberBody,
  parseListTillRegistersQuery,
  parseTillRegisterIdPathParam,
  parseYearPathParam,
} from '../../validation/till/registers.js';
import { TILL_BASE_PATH, type TillRouteContext, replyWithUnitError } from './context.js';

/**
 * The registers a business unit sells from (docs/modules/till.md,
 * "TillRegister"):
 *
 *   GET  .../till/registers                    includeInactive
 *   POST .../till/registers                    attach a cash register
 *   POST .../till/registers/:id/deactivate
 *   POST .../till/registers/:id/reactivate
 *   PUT  .../till/registers/:id/years/:year    the first receipt number
 *                                              of that calendar year
 *
 * A register is returned with the cash register behind it (its code and
 * its premises' code are the second and third part of a receipt number)
 * and the first numbers set for its years. `canSell` says whether a
 * sale from it would be accepted right now.
 *
 * The listing is not paginated: a venue has a handful of registers.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body, query, id, year or first number
 *   404 - no such register in this business unit; a cash register that
 *         is not in the unit's company
 *   409 - cash register inactive or already attached; the register has
 *         already issued a receipt in that year; or the business unit
 *         itself is inactive
 */
const BASE = `${TILL_BASE_PATH}/registers`;

export function registerTillRegisterRoutes(app: FastifyInstance, ctx: TillRouteContext): void {
  const preHandler = ctx.guard;

  /** One register of the unit as it is now, for the answer to a write. */
  async function described(
    businessUnitId: BusinessUnitId,
    id: TillRegisterId,
  ): Promise<Record<string, unknown>> {
    const all = await withTenantTx(ctx.userDb, (tx) =>
      describeTillRegisters(tx, ctx.deps, businessUnitId, { includeInactive: true }),
    );
    const one = all.find((d) => d.register.id === id);
    if (one === undefined) {
      throw new Error(`till register ${id} disappeared after it was written`);
    }
    return serializeTillRegister(one);
  }

  app.get(BASE, { preHandler }, async (request, reply) => {
    const query = parseListTillRegistersQuery(request.query);
    if (!isOk(query)) {
      return reply.code(400).send({ error: 'invalid_query', issues: query.error.issues });
    }
    const unit = guardedBusinessUnit(request);

    const registers = await withTenantTx(ctx.userDb, (tx) =>
      describeTillRegisters(tx, ctx.deps, unit.id, query.value),
    );
    return reply.code(200).send({ registers: registers.map(serializeTillRegister) });
  });

  app.post(BASE, { preHandler }, async (request, reply) => {
    const body = parseAttachTillRegisterBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidCashRegisterId':
          return reply.code(400).send({ error: 'invalid_cash_register_id', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);

    const result = await attachTillRegister(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      ...body.value,
    });
    if (!isOk(result)) {
      const e = result.error;
      switch (e.kind) {
        case 'BusinessUnitNotFound':
        case 'BusinessUnitInactive':
          return replyWithUnitError(reply, e);
        case 'CashRegisterNotFound':
          return reply.code(404).send({ error: 'cash_register_not_found', ...e });
        case 'CashRegisterInactive':
        case 'CashRegisterAlreadyAttached':
          return reply.code(409).send({ error: e.kind, ...e });
      }
    }
    return reply.code(201).send(await described(unit.id, result.value.id));
  });

  for (const [action, service] of [
    ['deactivate', deactivateTillRegister],
    ['reactivate', reactivateTillRegister],
  ] as const) {
    app.post(`${BASE}/:id/${action}`, { preHandler }, async (request, reply) => {
      const path = parseTillRegisterIdPathParam(request.params);
      if (path.kind !== 'ok') return replyWithBadId(reply, path);
      const body = parseLifecycleBody(request.body);
      if (!isOk(body)) {
        return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
      }
      const unit = guardedBusinessUnit(request);

      const result = await service(ctx.userDb, ctx.deps, unit.id, path.id, body.value.reason);
      if (!isOk(result)) {
        const e = result.error;
        switch (e.kind) {
          case 'BusinessUnitNotFound':
          case 'BusinessUnitInactive':
            return replyWithUnitError(reply, e);
          case 'TillRegisterNotFound':
            return reply.code(404).send({ error: 'till_register_not_found', ...e });
        }
      }
      return reply.code(200).send(await described(unit.id, result.value.id));
    });
  }

  app.put(`${BASE}/:id/years/:year`, { preHandler }, async (request, reply) => {
    const path = parseTillRegisterIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadId(reply, path);
    const year = parseYearPathParam(request.params);
    if (year === null) {
      return reply.code(400).send({ error: 'invalid_number_year' });
    }
    const body = parseFirstNumberBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);

    const result = await setRegisterFirstNumber(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      tillRegisterId: path.id,
      year,
      firstNumber: body.value.firstNumber,
    });
    return match(result, {
      ok: (written) => reply.code(200).send(written),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessUnitNotFound':
          case 'BusinessUnitInactive':
            return replyWithUnitError(reply, e);
          case 'TillRegisterNotFound':
            return reply.code(404).send({ error: 'till_register_not_found', ...e });
          case 'InvalidNumberYear':
            return reply.code(400).send({ error: 'invalid_number_year', ...e });
          case 'InvalidFirstNumber':
            return reply.code(400).send({ error: 'invalid_first_number', ...e });
          case 'RegisterAlreadyIssuedInYear':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });
}

function replyWithBadId(
  reply: FastifyReply,
  path: Exclude<ReturnType<typeof parseTillRegisterIdPathParam>, { kind: 'ok' }>,
): FastifyReply {
  if (path.kind === 'invalid_path_param') {
    return reply.code(400).send({ error: 'invalid_path_param' });
  }
  return reply.code(400).send({ error: 'invalid_till_register_id', details: path.details });
}

function serializeTillRegister(details: TillRegisterDetails): Record<string, unknown> {
  const { register, cashRegister, years } = details;
  return {
    id: register.id,
    tenantId: register.tenantId,
    businessUnitId: register.businessUnitId,
    legalEntityId: register.legalEntityId,
    cashRegisterId: register.cashRegisterId,
    cashRegister: {
      code: cashRegister.code,
      name: cashRegister.name,
      premisesCode: cashRegister.premisesCode,
      currency: cashRegister.currency,
      linkedAccountId: cashRegister.linkedAccountId,
      isActive: cashRegister.isActive,
      premisesIsActive: cashRegister.premisesIsActive,
    },
    // The four things a sale checks about a register (till.md, "TillRegister").
    canSell:
      register.isActive &&
      cashRegister.isActive &&
      cashRegister.premisesIsActive &&
      cashRegister.linkedAccountId !== null,
    years: years.map((y) => ({ year: y.year, firstNumber: y.firstNumber })),
    metadata: register.metadata,
    isActive: register.isActive,
    deactivatedAt: register.deactivatedAt === null ? null : register.deactivatedAt.toISOString(),
    createdAt: register.createdAt.toISOString(),
    updatedAt: register.updatedAt.toISOString(),
  };
}
