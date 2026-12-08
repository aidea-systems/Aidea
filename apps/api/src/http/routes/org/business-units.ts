import { isOk, match, parseBusinessUnitId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type BusinessUnit,
  type CreateBusinessUnitDeps,
  createBusinessUnit,
  deactivateBusinessUnit,
  findBusinessUnitById,
  listBusinessUnits,
  reactivateBusinessUnit,
  updateBusinessUnit,
} from '@bi/org';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { encodeCursor } from '../../cursors.js';
import { registerLifecycleRoutes } from '../../lib/lifecycle-routes.js';
import {
  type ListBusinessUnitsValidationError,
  parseBusinessUnitIdPathParam,
  parseCreateBusinessUnitBody,
  parseListBusinessUnitsQuery,
  parseUpdateBusinessUnitBody,
} from '../../validation/org/business-units.js';

/**
 * Business unit routes (org module) per ADR 0014 (read side) and ADR 0013
 * (write side). See docs/modules/org.md.
 *
 * Endpoints:
 *   GET   /v1/business-units
 *   GET   /v1/business-units/:id
 *   POST  /v1/business-units
 *   PATCH /v1/business-units/:id
 *   POST  /v1/business-units/:id/deactivate   (via registerLifecycleRoutes)
 *   POST  /v1/business-units/:id/reactivate   (via registerLifecycleRoutes)
 *
 * Domain errors map to:
 *   400 - validation failures (body, query, ids, cursor)
 *   404 - not found, or in another tenant (RLS hides it); also a legal
 *         entity that is missing, inactive or in another tenant, and a
 *         parent unit that is missing or in another tenant
 *   409 - name already used in the tenant, editing an inactive unit, or
 *         a parent unit that exists but cannot take this outlet
 *         (inactive, in another legal entity, or itself an outlet)
 */
export interface BusinessUnitsRoutesOptions {
  userDb: Database;
  /** What the org module needs from other modules, wired by the composition root. */
  deps: CreateBusinessUnitDeps;
}

export const businessUnitsRoutes: FastifyPluginAsync<BusinessUnitsRoutesOptions> = async (
  app,
  opts,
) => {
  app.get('/v1/business-units', async (request, reply) => {
    const parsed = parseListBusinessUnitsQuery(request.query);
    if (!isOk(parsed)) {
      return replyWithListValidationError(reply, parsed.error);
    }
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(opts.userDb, (tx) =>
      listBusinessUnits(tx, filters, cursor, limit),
    );

    return reply.code(200).send({
      businessUnits: page.businessUnits.map(serializeBusinessUnit),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get('/v1/business-units/:id', async (request, reply) => {
    const path = parseBusinessUnitIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_business_unit_id') {
      return reply.code(400).send({ error: 'invalid_business_unit_id', details: path.details });
    }
    const unit = await withTenantTx(opts.userDb, (tx) => findBusinessUnitById(tx, path.id));
    if (unit === null) {
      return reply.code(404).send({ error: 'business_unit_not_found' });
    }
    return reply.code(200).send(serializeBusinessUnit(unit));
  });

  app.post('/v1/business-units', async (request, reply) => {
    const parsed = parseCreateBusinessUnitBody(request.body);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidLegalEntityId':
          return reply.code(400).send({ error: 'invalid_legal_entity_id', details: e.details });
        case 'InvalidParentUnitId':
          return reply.code(400).send({ error: 'invalid_parent_unit_id', details: e.details });
        case 'InvalidTimeZone':
          return reply.code(400).send({ error: 'invalid_time_zone', details: e.details });
      }
    }

    const result = await createBusinessUnit(opts.userDb, opts.deps, parsed.value);
    return match(result, {
      ok: (unit) => reply.code(201).send(serializeBusinessUnit(unit)),
      err: (e) => {
        switch (e.kind) {
          case 'LegalEntityNotFound':
            return reply.code(404).send({ error: 'legal_entity_not_found', ...e });
          case 'ParentUnitNotFound':
            return reply.code(404).send({ error: 'parent_unit_not_found', ...e });
          case 'BusinessUnitNameAlreadyExists':
          case 'ParentUnitInactive':
          case 'ParentUnitInAnotherLegalEntity':
          case 'ParentUnitIsAnOutlet':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.patch('/v1/business-units/:id', async (request, reply) => {
    const path = parseBusinessUnitIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_business_unit_id') {
      return reply.code(400).send({ error: 'invalid_business_unit_id', details: path.details });
    }
    const body = parseUpdateBusinessUnitBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidTimeZone':
          return reply.code(400).send({ error: 'invalid_time_zone', details: e.details });
      }
    }

    const result = await updateBusinessUnit(opts.userDb, path.id, body.value);
    return match(result, {
      ok: (unit) => reply.code(200).send(serializeBusinessUnit(unit)),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessUnitNotFound':
            return reply.code(404).send({ error: 'business_unit_not_found', ...e });
          case 'CannotUpdateInactiveBusinessUnit':
          case 'BusinessUnitNameAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  registerLifecycleRoutes(app, opts.userDb, {
    basePath: '/v1/business-units',
    entityName: 'business_unit',
    parseId: parseBusinessUnitId,
    deactivate: deactivateBusinessUnit,
    reactivate: reactivateBusinessUnit,
    serialize: serializeBusinessUnit,
    mapDeactivateError: (e) => {
      switch (e.kind) {
        case 'BusinessUnitNotFound':
          return { status: 404, body: { error: 'business_unit_not_found', ...e } };
      }
    },
    mapReactivateError: (e) => {
      switch (e.kind) {
        case 'BusinessUnitNotFound':
          return { status: 404, body: { error: 'business_unit_not_found', ...e } };
      }
    },
  });
};

function replyWithListValidationError(
  reply: FastifyReply,
  err: ListBusinessUnitsValidationError,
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

function serializeBusinessUnit(unit: BusinessUnit): Record<string, unknown> {
  return {
    id: unit.id,
    tenantId: unit.tenantId,
    legalEntityId: unit.legalEntityId,
    name: unit.name,
    industry: unit.industry,
    parentUnitId: unit.parentUnitId,
    city: unit.city,
    address: unit.address,
    businessDayStartHour: unit.businessDayStartHour,
    timeZone: unit.timeZone,
    metadata: unit.metadata,
    isActive: unit.isActive,
    deactivatedAt: unit.deactivatedAt === null ? null : unit.deactivatedAt.toISOString(),
    createdAt: unit.createdAt.toISOString(),
    updatedAt: unit.updatedAt.toISOString(),
  };
}
