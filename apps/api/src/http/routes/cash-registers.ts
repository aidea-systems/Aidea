import { isOk, match, parseCashRegisterId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type CashRegister,
  createCashRegister,
  deactivateCashRegister,
  findCashRegisterById,
  listCashRegisters,
  reactivateCashRegister,
  updateCashRegister,
} from '@bi/financial';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { encodeCursor } from '../cursors.js';
import { registerLifecycleRoutes } from '../lib/lifecycle-routes.js';
import {
  type ListCashRegistersValidationError,
  parseCashRegisterIdPathParam,
  parseCreateCashRegisterBody,
  parseListCashRegistersQuery,
  parseUpdateCashRegisterBody,
} from '../validation/cash-registers.js';

/**
 * Cash register routes per ADR 0014 (read side) and ADR 0013 (write
 * side). Model in docs/domain-model.md "CashRegister".
 *
 * Endpoints:
 *   GET   /v1/cash-registers                  cursor-paginated by name;
 *                                             filters legalEntityId,
 *                                             businessPremisesId,
 *                                             includeInactive
 *   GET   /v1/cash-registers/:id
 *   POST  /v1/cash-registers
 *   PATCH /v1/cash-registers/:id              name, linkedAccountId,
 *                                             metadata
 *   POST  /v1/cash-registers/:id/deactivate   (registerLifecycleRoutes)
 *   POST  /v1/cash-registers/:id/reactivate   (registerLifecycleRoutes)
 *
 * `code` is the register's number within its premises, as a string of
 * digits. It, the premises and the currency are set at creation and
 * cannot be changed. The legal entity is the premises' and is never
 * sent.
 *
 * Status codes:
 *   400 - malformed body, query, id or cursor; a code that is not a
 *         number without leading zeros
 *   404 - not found, or in another tenant; also a premises or a linked
 *         account that cannot be found (an account in another legal
 *         entity counts as not found)
 *   409 - code already used in the premises, premises inactive, linked
 *         account in another currency, or editing an inactive register
 */
export interface CashRegistersRoutesOptions {
  userDb: Database;
}

export const cashRegistersRoutes: FastifyPluginAsync<CashRegistersRoutesOptions> = async (
  app,
  opts,
) => {
  app.get('/v1/cash-registers', async (request, reply) => {
    const parsed = parseListCashRegistersQuery(request.query);
    if (!isOk(parsed)) {
      return replyWithListValidationError(reply, parsed.error);
    }
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(opts.userDb, (tx) =>
      listCashRegisters(tx, filters, cursor, limit),
    );

    return reply.code(200).send({
      cashRegisters: page.cashRegisters.map(serializeCashRegister),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get('/v1/cash-registers/:id', async (request, reply) => {
    const path = parseCashRegisterIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_cash_register_id') {
      return reply.code(400).send({ error: 'invalid_cash_register_id', details: path.details });
    }
    const register = await withTenantTx(opts.userDb, (tx) => findCashRegisterById(tx, path.id));
    if (register === null) {
      return reply.code(404).send({ error: 'cash_register_not_found' });
    }
    return reply.code(200).send(serializeCashRegister(register));
  });

  app.post('/v1/cash-registers', async (request, reply) => {
    const parsed = parseCreateCashRegisterBody(request.body);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidBusinessPremisesId':
          return reply
            .code(400)
            .send({ error: 'invalid_business_premises_id', details: e.details });
        case 'InvalidCode':
          return reply.code(400).send({ error: 'invalid_cash_register_code', details: e.details });
        case 'InvalidLinkedAccountId':
          return reply.code(400).send({ error: 'invalid_linked_account_id', details: e.details });
      }
    }

    const result = await createCashRegister(opts.userDb, parsed.value);
    return match(result, {
      ok: (register) => reply.code(201).send(serializeCashRegister(register)),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessPremisesNotFound':
            return reply.code(404).send({ error: 'business_premises_not_found', ...e });
          case 'LinkedAccountNotFound':
            return reply.code(404).send({ error: 'account_not_found', ...e });
          case 'BusinessPremisesInactive':
          case 'LinkedAccountCurrencyMismatch':
          case 'CashRegisterCodeAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.patch('/v1/cash-registers/:id', async (request, reply) => {
    const path = parseCashRegisterIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_cash_register_id') {
      return reply.code(400).send({ error: 'invalid_cash_register_id', details: path.details });
    }
    const body = parseUpdateCashRegisterBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidLinkedAccountId':
          return reply.code(400).send({ error: 'invalid_linked_account_id', details: e.details });
      }
    }

    const result = await updateCashRegister(opts.userDb, path.id, body.value);
    return match(result, {
      ok: (register) => reply.code(200).send(serializeCashRegister(register)),
      err: (e) => {
        switch (e.kind) {
          case 'CashRegisterNotFound':
            return reply.code(404).send({ error: 'cash_register_not_found', ...e });
          case 'LinkedAccountNotFound':
            return reply.code(404).send({ error: 'account_not_found', ...e });
          case 'CannotUpdateInactiveCashRegister':
          case 'LinkedAccountCurrencyMismatch':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  registerLifecycleRoutes(app, opts.userDb, {
    basePath: '/v1/cash-registers',
    entityName: 'cash_register',
    parseId: parseCashRegisterId,
    deactivate: deactivateCashRegister,
    reactivate: reactivateCashRegister,
    serialize: serializeCashRegister,
    mapDeactivateError: (e) => {
      switch (e.kind) {
        case 'CashRegisterNotFound':
          return { status: 404, body: { error: 'cash_register_not_found', ...e } };
      }
    },
    mapReactivateError: (e) => {
      switch (e.kind) {
        case 'CashRegisterNotFound':
          return { status: 404, body: { error: 'cash_register_not_found', ...e } };
      }
    },
  });
};

function replyWithListValidationError(
  reply: FastifyReply,
  err: ListCashRegistersValidationError,
): FastifyReply {
  switch (err.kind) {
    case 'InvalidQuery':
      return reply.code(400).send({ error: 'invalid_query', issues: err.issues });
    case 'InvalidLegalEntityId':
      return reply.code(400).send({ error: 'invalid_legal_entity_id', details: err.details });
    case 'InvalidBusinessPremisesId':
      return reply.code(400).send({ error: 'invalid_business_premises_id', details: err.details });
    case 'InvalidCursor':
      return reply.code(400).send({ error: 'invalid_cursor', details: err.details });
  }
}

function serializeCashRegister(register: CashRegister): Record<string, unknown> {
  return {
    id: register.id,
    tenantId: register.tenantId,
    legalEntityId: register.legalEntityId,
    businessPremisesId: register.businessPremisesId,
    // A string of digits, e.g. "1".
    code: register.code,
    name: register.name,
    currency: register.currency,
    linkedAccountId: register.linkedAccountId,
    metadata: register.metadata,
    isActive: register.isActive,
    deactivatedAt: register.deactivatedAt === null ? null : register.deactivatedAt.toISOString(),
    createdAt: register.createdAt.toISOString(),
    updatedAt: register.updatedAt.toISOString(),
  };
}
