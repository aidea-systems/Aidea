import { isOk, match } from '@bi/core';
import { withTenantTx } from '@bi/db';
import {
  createDiningArea,
  createDiningTable,
  deactivateDiningArea,
  deactivateDiningTable,
  listDiningAreas,
  listDiningTables,
  reactivateDiningArea,
  reactivateDiningTable,
  readFloor,
  updateDiningArea,
  updateDiningTable,
} from '@bi/table-service';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { encodeCursor } from '../../cursors.js';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { parseLifecycleBody } from '../../validation/lifecycle.js';
import {
  type TableBodyError,
  parseCreateDiningAreaBody,
  parseCreateDiningTableBody,
  parseDiningAreaIdPathParam,
  parseDiningTableIdPathParam,
  parseListDiningAreasQuery,
  parseListDiningTablesQuery,
  parseUpdateDiningAreaBody,
  parseUpdateDiningTableBody,
} from '../../validation/table-service/floor.js';
import {
  TABLE_SERVICE_BASE_PATH,
  type TableServiceRouteContext,
  replyWithBadId,
  replyWithUnitError,
} from './context.js';
import { serializeDiningArea, serializeDiningTable, serializeTabSummary } from './serialize.js';

/**
 * A venue's areas and tables (docs/modules/table-service.md):
 *
 *   GET   .../table-service/areas                    ?includeInactive, cursor, limit
 *   POST  .../table-service/areas                    name, sortOrder, metadata
 *   PATCH .../table-service/areas/:id
 *   POST  .../table-service/areas/:id/deactivate | reactivate
 *
 *   GET   .../table-service/tables                   ?diningAreaId, includeInactive, ...
 *   POST  .../table-service/tables                   diningAreaId, label, seats, shape, position, ...
 *   PATCH .../table-service/tables/:id
 *   POST  .../table-service/tables/:id/deactivate | reactivate
 *
 *   GET   .../table-service/floor                    areas, their tables, open tabs
 *
 * The floor is what a tablet shows to choose a table from: active areas
 * in the order to show them, each with its active tables, each table
 * with its open tab (since when, by whom, how many pieces, the total at
 * today's prices) or `null`. It is read whole, without paging.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body, query, id or cursor
 *   404 - no such area or table in this business unit
 *   409 - a name or label already used in the unit; an inactive area or
 *         table that was to be changed; a table for an inactive area;
 *         an area that still has active tables; a table that still has
 *         an open tab; or the business unit itself is inactive
 */
const AREAS = `${TABLE_SERVICE_BASE_PATH}/areas`;
const TABLES = `${TABLE_SERVICE_BASE_PATH}/tables`;
const FLOOR = `${TABLE_SERVICE_BASE_PATH}/floor`;

/** Why a table's body was refused, each cause with a 400 of its own. */
function replyWithTableBodyError(reply: FastifyReply, e: TableBodyError): FastifyReply {
  switch (e.kind) {
    case 'InvalidBody':
      return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
    case 'InvalidDiningAreaId':
      return reply.code(400).send({ error: 'invalid_dining_area_id', details: e.details });
    case 'InvalidDiningTableShape':
      return reply.code(400).send({ error: 'invalid_table_shape', input: e.input });
    case 'InvalidTablePosition':
      return reply.code(400).send({ error: 'invalid_table_position', field: e.field });
  }
}

export function registerFloorRoutes(app: FastifyInstance, ctx: TableServiceRouteContext): void {
  const preHandler = ctx.guard;

  // ---------------------------------------------------------------------------
  // The floor.
  // ---------------------------------------------------------------------------

  app.get(FLOOR, { preHandler }, async (request, reply) => {
    const unit = guardedBusinessUnit(request);
    const floor = await withTenantTx(ctx.userDb, (tx) => readFloor(tx, ctx.deps, unit.id));
    return reply.code(200).send({
      areas: floor.areas.map(({ area, tables }) => ({
        id: area.id,
        name: area.name,
        sortOrder: area.sortOrder,
        tables: tables.map(({ table, openTab }) => ({
          id: table.id,
          label: table.label,
          seats: table.seats,
          sortOrder: table.sortOrder,
          shape: table.shape,
          position: table.position === null ? null : { x: table.position.x, y: table.position.y },
          openTab: openTab === null ? null : serializeTabSummary(openTab),
        })),
      })),
    });
  });

  // ---------------------------------------------------------------------------
  // Areas.
  // ---------------------------------------------------------------------------

  app.get(AREAS, { preHandler }, async (request, reply) => {
    const parsed = parseListDiningAreasQuery(request.query);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidQuery':
          return reply.code(400).send({ error: 'invalid_query', issues: e.issues });
        case 'InvalidCursor':
          return reply.code(400).send({ error: 'invalid_cursor', details: e.details });
        case 'InvalidDiningAreaId':
          return reply.code(400).send({ error: 'invalid_dining_area_id', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);
    const { filters, cursor, limit } = parsed.value;
    const page = await withTenantTx(ctx.userDb, (tx) =>
      listDiningAreas(tx, unit.id, filters, cursor, limit),
    );
    return reply.code(200).send({
      diningAreas: page.diningAreas.map(serializeDiningArea),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.post(AREAS, { preHandler }, async (request, reply) => {
    const body = parseCreateDiningAreaBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const result = await createDiningArea(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      ...body.value,
    });
    return match(result, {
      ok: (area) => reply.code(201).send(serializeDiningArea(area)),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessUnitNotFound':
          case 'BusinessUnitInactive':
            return replyWithUnitError(reply, e);
          case 'DiningAreaNameAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.patch(`${AREAS}/:id`, { preHandler }, async (request, reply) => {
    const path = parseDiningAreaIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'dining_area', path);
    const body = parseUpdateDiningAreaBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const result = await updateDiningArea(ctx.userDb, ctx.deps, unit.id, path.id, body.value);
    return match(result, {
      ok: (area) => reply.code(200).send(serializeDiningArea(area)),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessUnitNotFound':
          case 'BusinessUnitInactive':
            return replyWithUnitError(reply, e);
          case 'DiningAreaNotFound':
            return reply.code(404).send({ error: 'dining_area_not_found', ...e });
          case 'CannotUpdateInactiveDiningArea':
          case 'DiningAreaNameAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  for (const [action, service] of [
    ['deactivate', deactivateDiningArea],
    ['reactivate', reactivateDiningArea],
  ] as const) {
    app.post(`${AREAS}/:id/${action}`, { preHandler }, async (request, reply) => {
      const path = parseDiningAreaIdPathParam(request.params);
      if (path.kind !== 'ok') return replyWithBadId(reply, 'dining_area', path);
      const body = parseLifecycleBody(request.body);
      if (!isOk(body)) {
        return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
      }
      const unit = guardedBusinessUnit(request);
      const result = await service(ctx.userDb, ctx.deps, unit.id, path.id, body.value.reason);
      return match(result, {
        ok: (area) => reply.code(200).send(serializeDiningArea(area)),
        err: (e) => {
          switch (e.kind) {
            case 'BusinessUnitNotFound':
            case 'BusinessUnitInactive':
              return replyWithUnitError(reply, e);
            case 'DiningAreaNotFound':
              return reply.code(404).send({ error: 'dining_area_not_found', ...e });
            case 'DiningAreaHasActiveTables':
              return reply.code(409).send({ error: e.kind, ...e });
          }
        },
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Tables.
  // ---------------------------------------------------------------------------

  app.get(TABLES, { preHandler }, async (request, reply) => {
    const parsed = parseListDiningTablesQuery(request.query);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidQuery':
          return reply.code(400).send({ error: 'invalid_query', issues: e.issues });
        case 'InvalidCursor':
          return reply.code(400).send({ error: 'invalid_cursor', details: e.details });
        case 'InvalidDiningAreaId':
          return reply.code(400).send({ error: 'invalid_dining_area_id', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);
    const { filters, cursor, limit } = parsed.value;
    const page = await withTenantTx(ctx.userDb, (tx) =>
      listDiningTables(tx, unit.id, filters, cursor, limit),
    );
    return reply.code(200).send({
      diningTables: page.diningTables.map(serializeDiningTable),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.post(TABLES, { preHandler }, async (request, reply) => {
    const body = parseCreateDiningTableBody(request.body);
    if (!isOk(body)) {
      return replyWithTableBodyError(reply, body.error);
    }
    const unit = guardedBusinessUnit(request);
    const result = await createDiningTable(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      ...body.value,
    });
    return match(result, {
      ok: (table) => reply.code(201).send(serializeDiningTable(table)),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessUnitNotFound':
          case 'BusinessUnitInactive':
            return replyWithUnitError(reply, e);
          case 'DiningAreaNotFound':
            return reply.code(404).send({ error: 'dining_area_not_found', ...e });
          case 'DiningAreaInactive':
          case 'DiningTableLabelAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.patch(`${TABLES}/:id`, { preHandler }, async (request, reply) => {
    const path = parseDiningTableIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'dining_table', path);
    const body = parseUpdateDiningTableBody(request.body);
    if (!isOk(body)) {
      return replyWithTableBodyError(reply, body.error);
    }
    const unit = guardedBusinessUnit(request);
    const result = await updateDiningTable(ctx.userDb, ctx.deps, unit.id, path.id, body.value);
    return match(result, {
      ok: (table) => reply.code(200).send(serializeDiningTable(table)),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessUnitNotFound':
          case 'BusinessUnitInactive':
            return replyWithUnitError(reply, e);
          case 'DiningTableNotFound':
            return reply.code(404).send({ error: 'dining_table_not_found', ...e });
          case 'DiningAreaNotFound':
            return reply.code(404).send({ error: 'dining_area_not_found', ...e });
          case 'DiningAreaInactive':
          case 'CannotUpdateInactiveDiningTable':
          case 'DiningTableLabelAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  for (const [action, service] of [
    ['deactivate', deactivateDiningTable],
    ['reactivate', reactivateDiningTable],
  ] as const) {
    app.post(`${TABLES}/:id/${action}`, { preHandler }, async (request, reply) => {
      const path = parseDiningTableIdPathParam(request.params);
      if (path.kind !== 'ok') return replyWithBadId(reply, 'dining_table', path);
      const body = parseLifecycleBody(request.body);
      if (!isOk(body)) {
        return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
      }
      const unit = guardedBusinessUnit(request);
      const result = await service(ctx.userDb, ctx.deps, unit.id, path.id, body.value.reason);
      return match(result, {
        ok: (table) => reply.code(200).send(serializeDiningTable(table)),
        err: (e) => {
          switch (e.kind) {
            case 'BusinessUnitNotFound':
            case 'BusinessUnitInactive':
              return replyWithUnitError(reply, e);
            case 'DiningTableNotFound':
              return reply.code(404).send({ error: 'dining_table_not_found', ...e });
            case 'DiningTableHasOpenTab':
            case 'DiningAreaInactive':
              return reply.code(409).send({ error: e.kind, ...e });
          }
        },
      });
    });
  }
}
