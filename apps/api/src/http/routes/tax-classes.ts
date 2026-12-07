import { isOk, match, parseTaxClassId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type TaxClass,
  createTaxClass,
  deactivateTaxClass,
  findTaxClassById,
  listTaxClasses,
  reactivateTaxClass,
  updateTaxClass,
} from '@bi/financial';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { encodeCursor } from '../cursors.js';
import { registerLifecycleRoutes } from '../lib/lifecycle-routes.js';
import {
  type ListTaxClassesValidationError,
  type TaxRateValidationError,
  parseCreateTaxClassBody,
  parseListTaxClassesQuery,
  parseTaxClassIdPathParam,
  parseUpdateTaxClassBody,
} from '../validation/tax-classes.js';

/**
 * Tax class routes per ADR 0014 (read side) and ADR 0013 (write side).
 * Model in docs/domain-model.md "TaxClass"; rates and the split rule in
 * ADR 0020.
 *
 * Endpoints:
 *   GET   /v1/tax-classes                  cursor-paginated by name;
 *                                          filters legalEntityId,
 *                                          includeInactive
 *   GET   /v1/tax-classes/:id
 *   POST  /v1/tax-classes
 *   PATCH /v1/tax-classes/:id              name, rates, metadata
 *   POST  /v1/tax-classes/:id/deactivate   (via registerLifecycleRoutes)
 *   POST  /v1/tax-classes/:id/reactivate   (via registerLifecycleRoutes)
 *
 * Rates are whole numbers of basis points on the wire: `vatRateBp: 2500`
 * is 25%.
 *
 * Status codes:
 *   400 - malformed body, query, id or cursor; a rate outside 0-10000
 *   404 - not found, or in another tenant (RLS hides it); also a legal
 *         entity that is missing, inactive or in another tenant
 *   409 - name already used in the legal entity, or editing an inactive
 *         class
 */
export interface TaxClassesRoutesOptions {
  userDb: Database;
}

export const taxClassesRoutes: FastifyPluginAsync<TaxClassesRoutesOptions> = async (app, opts) => {
  app.get('/v1/tax-classes', async (request, reply) => {
    const parsed = parseListTaxClassesQuery(request.query);
    if (!isOk(parsed)) {
      return replyWithListValidationError(reply, parsed.error);
    }
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(opts.userDb, (tx) =>
      listTaxClasses(tx, filters, cursor, limit),
    );

    return reply.code(200).send({
      taxClasses: page.taxClasses.map(serializeTaxClass),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get('/v1/tax-classes/:id', async (request, reply) => {
    const path = parseTaxClassIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_tax_class_id') {
      return reply.code(400).send({ error: 'invalid_tax_class_id', details: path.details });
    }
    const taxClass = await withTenantTx(opts.userDb, (tx) => findTaxClassById(tx, path.id));
    if (taxClass === null) {
      return reply.code(404).send({ error: 'tax_class_not_found' });
    }
    return reply.code(200).send(serializeTaxClass(taxClass));
  });

  app.post('/v1/tax-classes', async (request, reply) => {
    const parsed = parseCreateTaxClassBody(request.body);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidLegalEntityId':
          return reply.code(400).send({ error: 'invalid_legal_entity_id', details: e.details });
        case 'InvalidVatRate':
        case 'InvalidConsumptionTaxRate':
          return replyWithRateError(reply, e);
      }
    }

    const result = await createTaxClass(opts.userDb, parsed.value);
    return match(result, {
      ok: (taxClass) => reply.code(201).send(serializeTaxClass(taxClass)),
      err: (e) => {
        switch (e.kind) {
          case 'LegalEntityNotFound':
            return reply.code(404).send({ error: 'legal_entity_not_found', ...e });
          case 'TaxClassNameAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.patch('/v1/tax-classes/:id', async (request, reply) => {
    const path = parseTaxClassIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_tax_class_id') {
      return reply.code(400).send({ error: 'invalid_tax_class_id', details: path.details });
    }
    const body = parseUpdateTaxClassBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidVatRate':
        case 'InvalidConsumptionTaxRate':
          return replyWithRateError(reply, e);
      }
    }

    const result = await updateTaxClass(opts.userDb, path.id, body.value);
    return match(result, {
      ok: (taxClass) => reply.code(200).send(serializeTaxClass(taxClass)),
      err: (e) => {
        switch (e.kind) {
          case 'TaxClassNotFound':
            return reply.code(404).send({ error: 'tax_class_not_found', ...e });
          case 'CannotUpdateInactiveTaxClass':
          case 'TaxClassNameAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  registerLifecycleRoutes(app, opts.userDb, {
    basePath: '/v1/tax-classes',
    entityName: 'tax_class',
    parseId: parseTaxClassId,
    deactivate: deactivateTaxClass,
    reactivate: reactivateTaxClass,
    serialize: serializeTaxClass,
    mapDeactivateError: (e) => {
      switch (e.kind) {
        case 'TaxClassNotFound':
          return { status: 404, body: { error: 'tax_class_not_found', ...e } };
      }
    },
    mapReactivateError: (e) => {
      switch (e.kind) {
        case 'TaxClassNotFound':
          return { status: 404, body: { error: 'tax_class_not_found', ...e } };
      }
    },
  });
};

function replyWithListValidationError(
  reply: FastifyReply,
  err: ListTaxClassesValidationError,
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

function replyWithRateError(reply: FastifyReply, e: TaxRateValidationError): FastifyReply {
  switch (e.kind) {
    case 'InvalidVatRate':
      return reply.code(400).send({ error: 'invalid_vat_rate', details: e.details });
    case 'InvalidConsumptionTaxRate':
      return reply.code(400).send({ error: 'invalid_consumption_tax_rate', details: e.details });
  }
}

function serializeTaxClass(taxClass: TaxClass): Record<string, unknown> {
  return {
    id: taxClass.id,
    tenantId: taxClass.tenantId,
    legalEntityId: taxClass.legalEntityId,
    name: taxClass.name,
    // Whole basis points: 2500 is 25%.
    vatRateBp: taxClass.vatRateBp,
    consumptionTaxRateBp: taxClass.consumptionTaxRateBp,
    metadata: taxClass.metadata,
    isActive: taxClass.isActive,
    deactivatedAt: taxClass.deactivatedAt === null ? null : taxClass.deactivatedAt.toISOString(),
    createdAt: taxClass.createdAt.toISOString(),
    updatedAt: taxClass.updatedAt.toISOString(),
  };
}
