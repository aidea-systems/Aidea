import {
  createRatePlan,
  createRoom,
  createRoomType,
  deactivateRatePlan,
  deactivateRoom,
  deactivateRoomType,
  listRatePlans,
  listRoomTypes,
  listRooms,
  reactivateRatePlan,
  reactivateRoom,
  reactivateRoomType,
  updateRatePlan,
  updateRoom,
  updateRoomType,
} from '@bi/accommodation';
import {
  type BusinessUnitId,
  type InvalidIdError,
  type Result,
  isOk,
  parseRatePlanId,
  parseRoomId,
  parseRoomTypeId,
} from '@bi/core';
import { type TenantTx, withTenantTx } from '@bi/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { encodeCursor } from '../../cursors.js';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import {
  type ListQueryError,
  parseIdParam,
  parseSimpleListQuery,
} from '../../validation/accommodation/lists.js';
import {
  type SetupBodyError,
  parseCreateRatePlanBody,
  parseCreateRoomBody,
  parseCreateRoomTypeBody,
  parseUpdateRatePlanBody,
  parseUpdateRoomBody,
  parseUpdateRoomTypeBody,
} from '../../validation/accommodation/setup.js';
import { parseLifecycleBody } from '../../validation/lifecycle.js';
import {
  ACCOMMODATION_BASE_PATH,
  type AccommodationError,
  type AccommodationRouteContext,
  replyWithAccommodationError,
  replyWithBadId,
} from './context.js';
import { serializeRatePlan, serializeRoom, serializeRoomType } from './serialize.js';

/**
 * What a venue lets: its room types, rooms and rate plans
 * (docs/modules/accommodation.md). The three have the same five routes:
 *
 *   GET   .../accommodation/<entity>                ?includeInactive, cursor, limit
 *   POST  .../accommodation/<entity>
 *   PATCH .../accommodation/<entity>/:id
 *   POST  .../accommodation/<entity>/:id/deactivate | reactivate
 *
 * with `<entity>` one of `room-types` (name, capacity, rate),
 * `rooms` (roomTypeId, number, floor; also `?roomTypeId=`) and
 * `rate-plans` (name, includes, adjustmentBp).
 *
 * A price is `{ "amount": 11800, "currency": "EUR" }`: whole minor
 * units, for the room, per night, VAT included. A rate plan's
 * `adjustmentBp` is a signed number of basis points of the room type's
 * price. A room's type cannot be changed.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body, query, id, cursor or currency
 *   404 - nothing by that id in this business unit
 *   409 - a name or number already used; something inactive that was to
 *         be changed or used; a type that still has active rooms; a
 *         room that reservations still hold; or the business unit
 *         itself is inactive
 */
export function registerSetupRoutes(app: FastifyInstance, ctx: AccommodationRouteContext): void {
  const { userDb: db, deps } = ctx;

  registerEntity(app, ctx, {
    path: 'room-types',
    entity: 'room_type',
    listKey: 'roomTypes',
    parseId: parseRoomTypeId,
    parseList: (query) => parseSimpleListQuery(query, 'name', parseRoomTypeId),
    list: async (tx, unitId, q) => {
      const page = await listRoomTypes(tx, unitId, q.filters, q.cursor, q.limit);
      return { items: page.roomTypes.map(serializeRoomType), nextCursor: page.nextCursor };
    },
    parseCreate: parseCreateRoomTypeBody,
    create: (unitId, body) => createRoomType(db, deps, { businessUnitId: unitId, ...body }),
    parseUpdate: parseUpdateRoomTypeBody,
    update: (unitId, id, fields) => updateRoomType(db, deps, unitId, id, fields),
    deactivate: (unitId, id, reason) => deactivateRoomType(db, deps, unitId, id, reason),
    reactivate: (unitId, id, reason) => reactivateRoomType(db, deps, unitId, id, reason),
    serialize: serializeRoomType,
  });

  registerEntity(app, ctx, {
    path: 'rooms',
    entity: 'room',
    listKey: 'rooms',
    parseId: parseRoomId,
    parseList: (query) => {
      const parsed = parseSimpleListQuery(query, 'number', parseRoomId);
      if (!isOk(parsed)) return parsed;
      // `?roomTypeId=` narrows the list to one type.
      const raw = (query as Record<string, unknown> | null)?.roomTypeId;
      if (raw === undefined) return parsed;
      const roomTypeId = typeof raw === 'string' ? parseRoomTypeId(raw) : null;
      if (roomTypeId === null || !isOk(roomTypeId)) {
        return { kind: 'err', error: { kind: 'InvalidQuery', issues: [] } };
      }
      return {
        kind: 'ok',
        value: {
          ...parsed.value,
          filters: { ...parsed.value.filters, roomTypeId: roomTypeId.value },
        },
      };
    },
    list: async (tx, unitId, q) => {
      const page = await listRooms(tx, unitId, q.filters, q.cursor, q.limit);
      return { items: page.rooms.map(serializeRoom), nextCursor: page.nextCursor };
    },
    parseCreate: parseCreateRoomBody,
    create: (unitId, body) => createRoom(db, deps, { businessUnitId: unitId, ...body }),
    parseUpdate: parseUpdateRoomBody,
    update: (unitId, id, fields) => updateRoom(db, deps, unitId, id, fields),
    deactivate: (unitId, id, reason) => deactivateRoom(db, deps, unitId, id, reason),
    reactivate: (unitId, id, reason) => reactivateRoom(db, deps, unitId, id, reason),
    serialize: serializeRoom,
  });

  registerEntity(app, ctx, {
    path: 'rate-plans',
    entity: 'rate_plan',
    listKey: 'ratePlans',
    parseId: parseRatePlanId,
    parseList: (query) => parseSimpleListQuery(query, 'name', parseRatePlanId),
    list: async (tx, unitId, q) => {
      const page = await listRatePlans(tx, unitId, q.filters, q.cursor, q.limit);
      return { items: page.ratePlans.map(serializeRatePlan), nextCursor: page.nextCursor };
    },
    parseCreate: parseCreateRatePlanBody,
    create: (unitId, body) => createRatePlan(db, deps, { businessUnitId: unitId, ...body }),
    parseUpdate: parseUpdateRatePlanBody,
    update: (unitId, id, fields) => updateRatePlan(db, deps, unitId, id, fields),
    deactivate: (unitId, id, reason) => deactivateRatePlan(db, deps, unitId, id, reason),
    reactivate: (unitId, id, reason) => reactivateRatePlan(db, deps, unitId, id, reason),
    serialize: serializeRatePlan,
  });
}

type Outcome<Entity> = Promise<Result<Entity, AccommodationError>>;

/** The five routes of one entity, with what differs between the three handed in. */
type EntityRoutes<Id, Entity, ListQuery, CreateBody, UpdateFields> = {
  /** The path segment: `room-types`. */
  path: string;
  /** For error names: `invalid_room_type_id`. */
  entity: string;
  /** The key of the list in the answer: `roomTypes`. */
  listKey: string;
  parseId: (input: string) => Result<Id, InvalidIdError>;
  parseList: (query: unknown) => Result<ListQuery, ListQueryError>;
  list: (
    tx: TenantTx,
    unitId: BusinessUnitId,
    query: ListQuery,
  ) => Promise<{ items: Record<string, unknown>[]; nextCursor: object | null }>;
  parseCreate: (body: unknown) => Result<CreateBody, SetupBodyError>;
  create: (unitId: BusinessUnitId, body: CreateBody) => Outcome<Entity>;
  parseUpdate: (body: unknown) => Result<UpdateFields, SetupBodyError>;
  update: (unitId: BusinessUnitId, id: Id, fields: UpdateFields) => Outcome<Entity>;
  deactivate: (unitId: BusinessUnitId, id: Id, reason: string | undefined) => Outcome<Entity>;
  reactivate: (unitId: BusinessUnitId, id: Id, reason: string | undefined) => Outcome<Entity>;
  serialize: (entity: Entity) => Record<string, unknown>;
};

function replyWithBodyError(reply: FastifyReply, e: SetupBodyError): FastifyReply {
  switch (e.kind) {
    case 'InvalidBody':
      return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
    case 'InvalidCurrency':
      return reply.code(400).send({ error: 'invalid_currency', details: e.details });
    case 'InvalidRoomTypeId':
      return reply.code(400).send({ error: 'invalid_room_type_id', details: e.details });
  }
}

function registerEntity<Id, Entity, ListQuery, CreateBody, UpdateFields>(
  app: FastifyInstance,
  ctx: AccommodationRouteContext,
  routes: EntityRoutes<Id, Entity, ListQuery, CreateBody, UpdateFields>,
): void {
  const preHandler = ctx.guard;
  const base = `${ACCOMMODATION_BASE_PATH}/${routes.path}`;
  const send = async (reply: FastifyReply, status: number, outcome: Outcome<Entity>) => {
    const result = await outcome;
    return isOk(result)
      ? reply.code(status).send(routes.serialize(result.value))
      : replyWithAccommodationError(reply, result.error);
  };

  app.get(base, { preHandler }, async (request, reply) => {
    const query = routes.parseList(request.query);
    if (!isOk(query)) {
      const e = query.error;
      return e.kind === 'InvalidQuery'
        ? reply.code(400).send({ error: 'invalid_query', issues: e.issues })
        : reply.code(400).send({ error: 'invalid_cursor', details: e.details });
    }
    const unit = guardedBusinessUnit(request);
    const page = await withTenantTx(ctx.userDb, (tx) => routes.list(tx, unit.id, query.value));
    return reply.code(200).send({
      [routes.listKey]: page.items,
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.post(base, { preHandler }, async (request, reply) => {
    const body = routes.parseCreate(request.body);
    if (!isOk(body)) return replyWithBodyError(reply, body.error);
    const unit = guardedBusinessUnit(request);
    return send(reply, 201, routes.create(unit.id, body.value));
  });

  app.patch(`${base}/:id`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, routes.parseId);
    if (path.kind !== 'ok') return replyWithBadId(reply, routes.entity, path);
    const body = routes.parseUpdate(request.body);
    if (!isOk(body)) return replyWithBodyError(reply, body.error);
    const unit = guardedBusinessUnit(request);
    return send(reply, 200, routes.update(unit.id, path.id, body.value));
  });

  for (const action of ['deactivate', 'reactivate'] as const) {
    app.post(`${base}/:id/${action}`, { preHandler }, async (request, reply) => {
      const path = parseIdParam(request.params, routes.parseId);
      if (path.kind !== 'ok') return replyWithBadId(reply, routes.entity, path);
      const body = parseLifecycleBody(request.body);
      if (!isOk(body)) {
        return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
      }
      const unit = guardedBusinessUnit(request);
      return send(reply, 200, routes[action](unit.id, path.id, body.value.reason));
    });
  }
}
