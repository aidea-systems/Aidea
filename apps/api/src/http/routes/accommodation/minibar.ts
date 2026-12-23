import {
  type MinibarItem,
  createMinibarItem,
  deactivateMinibarItem,
  findReservationDetails,
  listMinibarItems,
  reactivateMinibarItem,
  readLastMinibarCheck,
  readMinibarRooms,
  recordMinibarCheck,
  setMinibarItemTaxClass,
  updateMinibarItem,
} from '@bi/accommodation';
import { isOk, parseMinibarItemId, parseRoomReservationId } from '@bi/core';
import { withTenantTx } from '@bi/db';
import { listUserNames } from '@bi/org';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { bigintToSafeNumber } from '../../serialize/bigint.js';
import { parseIdParam } from '../../validation/accommodation/lists.js';
import {
  parseCreateMinibarItemBody,
  parseMinibarCheckBody,
  parseMinibarTaxClassBody,
  parseUpdateMinibarItemBody,
} from '../../validation/accommodation/minibar.js';
import type { SetupBodyError } from '../../validation/accommodation/setup.js';
import { parseLifecycleBody } from '../../validation/lifecycle.js';
import {
  ACCOMMODATION_BASE_PATH,
  type AccommodationRouteContext,
  replyWithAccommodationError,
  replyWithBadId,
} from './context.js';

/**
 * The minibar (docs/modules/accommodation.md, "The minibar"; ADR 0025,
 * "The minibar, from the housekeeper's phone"):
 *
 *   GET   .../accommodation/minibar/rooms
 *   POST  .../accommodation/minibar/checks   { clientRequestId, roomId, used: [{ itemId, quantity }] }
 *   GET   .../accommodation/reservations/:id/minibar
 *
 *   GET   .../accommodation/minibar/items    ?includeInactive=true
 *   POST  .../accommodation/minibar/items    { name, price, sortOrder? }
 *   PATCH .../accommodation/minibar/items/:id
 *   POST  .../accommodation/minibar/items/:id/{deactivate,reactivate}
 *   PUT   .../accommodation/minibar/items/:id/tax-class   { taxClassId | null }
 *
 * The first two are a room attendant's (`minibar.record`): **their
 * answers name no guest, no reservation, no price and no amount.**
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   201 - recorded; 200 - a repeated request
 *   400 - malformed body, query or id
 *   404 - no such room, item or reservation in this unit
 *   409 - `NoStayForMinibar`, `MinibarItemNotOffered`,
 *         `BillAlreadyInvoiced` (both bills), `DepartmentNotSetUp`,
 *         `BillNotSetUp`; a name already used; an item switched off
 */
const MINIBAR = `${ACCOMMODATION_BASE_PATH}/minibar`;
const ITEMS = `${MINIBAR}/items`;

function serializeItem(item: MinibarItem): Record<string, unknown> {
  return {
    id: item.id,
    name: item.name,
    price: {
      amount: bigintToSafeNumber(item.price.amount, 'price'),
      currency: item.price.currency,
    },
    taxClassId: item.taxClassId,
    sortOrder: item.sortOrder,
    isActive: item.isActive,
  };
}

function replyWithBodyError(reply: FastifyReply, e: SetupBodyError): FastifyReply {
  return e.kind === 'InvalidBody'
    ? reply.code(400).send({ error: 'invalid_body', issues: e.issues })
    : reply.code(400).send({ error: 'invalid_currency', details: e.details });
}

export function registerMinibarRoutes(app: FastifyInstance, ctx: AccommodationRouteContext): void {
  const preHandler = ctx.guard;
  const { userDb: db, deps } = ctx;

  app.get(`${MINIBAR}/rooms`, { preHandler }, async (request, reply) => {
    const unit = guardedBusinessUnit(request);
    const read = await withTenantTx(db, (tx) => readMinibarRooms(tx, deps, unit.id));
    if (read === null) return reply.code(404).send({ error: 'business_unit_not_found' });
    return reply.code(200).send({
      rooms: read.rooms.map(({ room, checkedAt }) => ({
        roomId: room.id,
        roomNumber: room.number,
        floor: room.floor,
        checkedAt: checkedAt?.toISOString() ?? null,
      })),
      items: read.items.map(({ id, name }) => ({ id, name })),
    });
  });

  app.post(`${MINIBAR}/checks`, { preHandler }, async (request, reply) => {
    const body = parseMinibarCheckBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidClientRequestId':
          return reply.code(400).send({ error: 'invalid_client_request_id' });
        case 'InvalidId':
          return reply.code(400).send({ error: `invalid_${e.entity}_id`, details: e.details });
      }
    }
    const result = await recordMinibarCheck(db, deps, {
      businessUnitId: guardedBusinessUnit(request).id,
      ...body.value,
    });
    if (!isOk(result)) {
      // Which stay and which receipt are not a room attendant's to know.
      if (result.error.kind === 'BillAlreadyInvoiced') {
        return reply.code(409).send({ error: 'BillAlreadyInvoiced' });
      }
      return replyWithAccommodationError(reply, result.error);
    }
    const { check, roomNumber, repeated } = result.value;
    return reply.code(repeated ? 200 : 201).send({
      roomId: check.roomId,
      roomNumber,
      pieces: check.pieces,
      checkedAt: check.checkedAt.toISOString(),
      repeated,
    });
  });

  app.get(
    `${ACCOMMODATION_BASE_PATH}/reservations/:id/minibar`,
    { preHandler },
    async (request, reply) => {
      const path = parseIdParam(request.params, parseRoomReservationId);
      if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
      const unit = guardedBusinessUnit(request);
      const read = await withTenantTx(db, async (tx) => {
        if ((await findReservationDetails(tx, unit.id, path.id)) === null) return null;
        const { offered, lastCheck } = await readLastMinibarCheck(tx, unit.id, path.id);
        const names = lastCheck === null ? [] : await listUserNames(tx);
        return { offered, lastCheck, names };
      });
      if (read === null) return reply.code(404).send({ error: 'reservation_not_found' });
      const { offered, lastCheck, names } = read;
      return reply.code(200).send({
        offered,
        lastCheck:
          lastCheck === null
            ? null
            : {
                at: lastCheck.checkedAt.toISOString(),
                by: lastCheck.checkedBy,
                byName: names.find((entry) => entry.userId === lastCheck.checkedBy)?.name ?? null,
                pieces: lastCheck.pieces,
              },
      });
    },
  );

  app.get(ITEMS, { preHandler }, async (request, reply) => {
    const query = z
      .object({ includeInactive: z.enum(['true', 'false']).optional() })
      .strict()
      .safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({ error: 'invalid_query', issues: query.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const items = await withTenantTx(db, (tx) =>
      listMinibarItems(tx, unit.id, { includeInactive: query.data.includeInactive === 'true' }),
    );
    return reply.code(200).send({ items: items.map(serializeItem) });
  });

  app.post(ITEMS, { preHandler }, async (request, reply) => {
    const body = parseCreateMinibarItemBody(request.body);
    if (!isOk(body)) return replyWithBodyError(reply, body.error);
    const result = await createMinibarItem(db, deps, {
      businessUnitId: guardedBusinessUnit(request).id,
      ...body.value,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(201).send(serializeItem(result.value));
  });

  app.patch(`${ITEMS}/:id`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseMinibarItemId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'minibar_item', path);
    const body = parseUpdateMinibarItemBody(request.body);
    if (!isOk(body)) return replyWithBodyError(reply, body.error);
    const result = await updateMinibarItem(db, deps, {
      businessUnitId: guardedBusinessUnit(request).id,
      id: path.id,
      fields: body.value,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeItem(result.value));
  });

  for (const [action, change] of [
    ['deactivate', deactivateMinibarItem],
    ['reactivate', reactivateMinibarItem],
  ] as const) {
    app.post(`${ITEMS}/:id/${action}`, { preHandler }, async (request, reply) => {
      const path = parseIdParam(request.params, parseMinibarItemId);
      if (path.kind !== 'ok') return replyWithBadId(reply, 'minibar_item', path);
      const body = parseLifecycleBody(request.body);
      if (!isOk(body)) {
        return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
      }
      const { reason } = body.value;
      const result = await change(db, deps, {
        businessUnitId: guardedBusinessUnit(request).id,
        id: path.id,
        ...(reason === undefined ? {} : { reason }),
      });
      if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
      return reply.code(200).send(serializeItem(result.value));
    });
  }

  app.put(`${ITEMS}/:id/tax-class`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseMinibarItemId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'minibar_item', path);
    const body = parseMinibarTaxClassBody(request.body);
    if (!isOk(body)) {
      return body.error.kind === 'InvalidBody'
        ? reply.code(400).send({ error: 'invalid_body', issues: body.error.issues })
        : reply.code(400).send({ error: 'invalid_tax_class_id', details: body.error.details });
    }
    const result = await setMinibarItemTaxClass(db, deps, {
      businessUnitId: guardedBusinessUnit(request).id,
      id: path.id,
      ...body.value,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeItem(result.value));
  });
}
