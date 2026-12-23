import {
  type FoundItemEntry,
  closeFoundItem,
  listFoundItems,
  registerFoundItem,
  updateFoundItem,
} from '@bi/accommodation';
import { isOk, parseFoundItemId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { listUserNames } from '@bi/org';
import type { FastifyInstance } from 'fastify';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import {
  parseCloseFoundItemBody,
  parseFoundItemsQuery,
  parseRegisterFoundItemBody,
  parseUpdateFoundItemBody,
} from '../../validation/accommodation/found-items.js';
import { parseIdParam } from '../../validation/accommodation/lists.js';
import {
  ACCOMMODATION_BASE_PATH,
  type AccommodationRouteContext,
  replyWithAccommodationError,
  replyWithBadId,
} from './context.js';

/**
 * Lost and found (docs/modules/accommodation.md, "FoundItem"; ADR 0024,
 * "Lost and found"):
 *
 *   POST  .../accommodation/found-items
 *           { clientRequestId, description, storage, roomId? }
 *   GET   .../accommodation/found-items            ?reservationId=
 *   PATCH .../accommodation/found-items/:id        { description?, storage? }
 *   POST  .../accommodation/found-items/:id/close  { outcome, note? }
 *
 * Two permissions (ADR 0026, amendment of 2026-12-23). **Registering**
 * is for whoever finds a thing, a room attendant among them, who may
 * see no guest: its answer says what was registered and where it is
 * kept, and **never the stay**. **The list, correcting and ending** are
 * for the reception and whoever runs the hotel: an item names the stay
 * that last left its room, and its ending can name who collected it.
 *
 * An item is never deleted and ends once. The list has every item
 * still kept and those that ended in the last ninety days; with
 * `reservationId`, everything found after that stay, whatever its age.
 *
 * A description and a closing note can name a person: nothing here
 * logs either.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   201 - registered; 200 - a repeated request, with the item it made
 *   400 - malformed body, query or id; `ClosingNoteRequired` for an
 *         item that goes to someone without saying to whom
 *   404 - no such item, or room, in this unit
 *   409 - `FoundItemClosed`: the item has ended; the venue is closed
 */
const ITEMS = `${ACCOMMODATION_BASE_PATH}/found-items`;
const ITEM = `${ITEMS}/:id`;

const iso = (moment: Date | null): string | null => (moment === null ? null : moment.toISOString());

/** What whoever registered an item is told: no stay, and nothing of how other items ended. */
function serializeRegistered(entry: FoundItemEntry): Record<string, unknown> {
  const { item } = entry;
  return {
    id: item.id,
    description: item.description,
    roomId: item.roomId,
    roomNumber: entry.roomNumber,
    storage: item.storage,
    status: item.status,
    foundAt: item.foundAt.toISOString(),
  };
}

/** An item as the list has it, for a reader who may see guests. */
function serializeFoundItem(
  entry: FoundItemEntry,
  nameOf: (userId: string) => string | null,
): Record<string, unknown> {
  const { item, lastStay } = entry;
  return {
    ...serializeRegistered(entry),
    foundBy: item.foundBy,
    foundByName: nameOf(item.foundBy),
    lastStay:
      lastStay === null
        ? null
        : {
            reservationId: lastStay.reservationId,
            code: lastStay.code,
            checkedOutAt: iso(lastStay.checkedOutAt),
          },
    closing:
      item.closing === null
        ? null
        : {
            at: item.closing.at.toISOString(),
            by: item.closing.by,
            byName: nameOf(item.closing.by),
            note: item.closing.note,
          },
  };
}

/** Each user's name by id, for the items about to be sent. */
async function namesOfUsers(db: Database): Promise<(userId: string) => string | null> {
  const names = await withTenantTx(db, (tx) => listUserNames(tx));
  const byId = new Map(names.map((entry) => [entry.userId, entry.name]));
  return (userId) => byId.get(userId) ?? null;
}

export function registerFoundItemRoutes(
  app: FastifyInstance,
  ctx: AccommodationRouteContext,
): void {
  const preHandler = ctx.guard;
  const { userDb: db, deps } = ctx;

  app.post(ITEMS, { preHandler }, async (request, reply) => {
    const body = parseRegisterFoundItemBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidClientRequestId':
          return reply.code(400).send({ error: 'invalid_client_request_id' });
        case 'InvalidRoomId':
          return reply.code(400).send({ error: 'invalid_room_id', details: e.details });
      }
    }
    const result = await registerFoundItem(db, deps, {
      businessUnitId: guardedBusinessUnit(request).id,
      ...body.value,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply
      .code(result.value.repeated ? 200 : 201)
      .send({ ...serializeRegistered(result.value), repeated: result.value.repeated });
  });

  app.get(ITEMS, { preHandler }, async (request, reply) => {
    const query = parseFoundItemsQuery(request.query);
    if (!isOk(query)) {
      return query.error.kind === 'InvalidQuery'
        ? reply.code(400).send({ error: 'invalid_query', issues: query.error.issues })
        : reply.code(400).send({ error: 'invalid_reservation_id', details: query.error.details });
    }
    const unit = guardedBusinessUnit(request);
    const items = await withTenantTx(db, (tx) => listFoundItems(tx, deps, unit.id, query.value));
    const nameOf = await namesOfUsers(db);
    return reply.code(200).send({ items: items.map((entry) => serializeFoundItem(entry, nameOf)) });
  });

  app.patch(ITEM, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseFoundItemId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'found_item', path);
    const body = parseUpdateFoundItemBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const result = await updateFoundItem(db, deps, {
      businessUnitId: guardedBusinessUnit(request).id,
      id: path.id,
      fields: body.value,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeFoundItem(result.value, await namesOfUsers(db)));
  });

  app.post(`${ITEM}/close`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseFoundItemId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'found_item', path);
    const body = parseCloseFoundItemBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const result = await closeFoundItem(db, deps, {
      businessUnitId: guardedBusinessUnit(request).id,
      id: path.id,
      ...body.value,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeFoundItem(result.value, await namesOfUsers(db)));
  });
}
