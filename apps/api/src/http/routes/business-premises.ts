import { isOk, match, parseBusinessPremisesId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type BusinessPremises,
  createBusinessPremises,
  deactivateBusinessPremises,
  findBusinessPremisesById,
  listBusinessPremises,
  reactivateBusinessPremises,
  updateBusinessPremises,
} from '@bi/financial';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { encodeCursor } from '../cursors.js';
import { registerLifecycleRoutes } from '../lib/lifecycle-routes.js';
import {
  type ListBusinessPremisesValidationError,
  parseBusinessPremisesIdPathParam,
  parseCreateBusinessPremisesBody,
  parseListBusinessPremisesQuery,
  parseUpdateBusinessPremisesBody,
} from '../validation/business-premises.js';

/**
 * Business premises routes per ADR 0014 (read side) and ADR 0013 (write
 * side). Model in docs/domain-model.md "BusinessPremises".
 *
 * Endpoints:
 *   GET   /v1/business-premises                  cursor-paginated by
 *                                                name; filters
 *                                                legalEntityId,
 *                                                includeInactive
 *   GET   /v1/business-premises/:id
 *   POST  /v1/business-premises
 *   PATCH /v1/business-premises/:id              name, address, metadata
 *   POST  /v1/business-premises/:id/deactivate   (registerLifecycleRoutes)
 *   POST  /v1/business-premises/:id/reactivate   (registerLifecycleRoutes)
 *
 * `code` is the code the premises is registered under with the tax
 * authority. It is set at creation and cannot be changed.
 *
 * Status codes:
 *   400 - malformed body, query, id or cursor; a code that is not 1-20
 *         letters and digits
 *   404 - not found, or in another tenant; also a legal entity that is
 *         missing, inactive or in another tenant
 *   409 - code already used in the legal entity, or editing an inactive
 *         premises
 */
export interface BusinessPremisesRoutesOptions {
  userDb: Database;
}

export const businessPremisesRoutes: FastifyPluginAsync<BusinessPremisesRoutesOptions> = async (
  app,
  opts,
) => {
  app.get('/v1/business-premises', async (request, reply) => {
    const parsed = parseListBusinessPremisesQuery(request.query);
    if (!isOk(parsed)) {
      return replyWithListValidationError(reply, parsed.error);
    }
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(opts.userDb, (tx) =>
      listBusinessPremises(tx, filters, cursor, limit),
    );

    return reply.code(200).send({
      businessPremises: page.businessPremises.map(serializeBusinessPremises),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get('/v1/business-premises/:id', async (request, reply) => {
    const path = parseBusinessPremisesIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_business_premises_id') {
      return reply.code(400).send({ error: 'invalid_business_premises_id', details: path.details });
    }
    const premises = await withTenantTx(opts.userDb, (tx) => findBusinessPremisesById(tx, path.id));
    if (premises === null) {
      return reply.code(404).send({ error: 'business_premises_not_found' });
    }
    return reply.code(200).send(serializeBusinessPremises(premises));
  });

  app.post('/v1/business-premises', async (request, reply) => {
    const parsed = parseCreateBusinessPremisesBody(request.body);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidLegalEntityId':
          return reply.code(400).send({ error: 'invalid_legal_entity_id', details: e.details });
        case 'InvalidCode':
          return reply
            .code(400)
            .send({ error: 'invalid_business_premises_code', details: e.details });
      }
    }

    const result = await createBusinessPremises(opts.userDb, parsed.value);
    return match(result, {
      ok: (premises) => reply.code(201).send(serializeBusinessPremises(premises)),
      err: (e) => {
        switch (e.kind) {
          case 'LegalEntityNotFound':
            return reply.code(404).send({ error: 'legal_entity_not_found', ...e });
          case 'BusinessPremisesCodeAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.patch('/v1/business-premises/:id', async (request, reply) => {
    const path = parseBusinessPremisesIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_business_premises_id') {
      return reply.code(400).send({ error: 'invalid_business_premises_id', details: path.details });
    }
    const body = parseUpdateBusinessPremisesBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }

    const result = await updateBusinessPremises(opts.userDb, path.id, body.value);
    return match(result, {
      ok: (premises) => reply.code(200).send(serializeBusinessPremises(premises)),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessPremisesNotFound':
            return reply.code(404).send({ error: 'business_premises_not_found', ...e });
          case 'CannotUpdateInactiveBusinessPremises':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  registerLifecycleRoutes(app, opts.userDb, {
    basePath: '/v1/business-premises',
    entityName: 'business_premises',
    parseId: parseBusinessPremisesId,
    deactivate: deactivateBusinessPremises,
    reactivate: reactivateBusinessPremises,
    serialize: serializeBusinessPremises,
    mapDeactivateError: (e) => {
      switch (e.kind) {
        case 'BusinessPremisesNotFound':
          return { status: 404, body: { error: 'business_premises_not_found', ...e } };
      }
    },
    mapReactivateError: (e) => {
      switch (e.kind) {
        case 'BusinessPremisesNotFound':
          return { status: 404, body: { error: 'business_premises_not_found', ...e } };
      }
    },
  });
};

function replyWithListValidationError(
  reply: FastifyReply,
  err: ListBusinessPremisesValidationError,
): FastifyReply {
  switch (err.kind) {
    case 'InvalidQuery':
      return reply.code(400).send({ error: 'invalid_query', issues: err.issues });
    case 'InvalidLegalEntityId':
      return reply.code(400).send({ error: 'invalid_legal_entity_id', details: err.details });
    case 'InvalidCursor':
      return reply.code(400).send({ error: 'invalid_cursor', details: err.details });
  }
}

function serializeBusinessPremises(premises: BusinessPremises): Record<string, unknown> {
  return {
    id: premises.id,
    tenantId: premises.tenantId,
    legalEntityId: premises.legalEntityId,
    code: premises.code,
    name: premises.name,
    address: premises.address,
    metadata: premises.metadata,
    isActive: premises.isActive,
    deactivatedAt: premises.deactivatedAt === null ? null : premises.deactivatedAt.toISOString(),
    createdAt: premises.createdAt.toISOString(),
    updatedAt: premises.updatedAt.toISOString(),
  };
}
