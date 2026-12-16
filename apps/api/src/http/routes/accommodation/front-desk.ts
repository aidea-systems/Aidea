import {
  formatReservationCode,
  readFrontDesk,
  readHotelRevenue,
  readHotelToday,
  readRoom,
  readRoomBoard,
  returnRoomToService,
  setRoomHousekeepingStatus,
  setRoomOutOfOrder,
} from '@bi/accommodation';
import { isOk, parseRoomId } from '@bi/core';
import { withTenantTx } from '@bi/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { parseIdParam } from '../../validation/accommodation/lists.js';
import {
  parseHousekeepingStatusBody,
  parseOutOfOrderBody,
} from '../../validation/accommodation/room-state.js';
import {
  ACCOMMODATION_BASE_PATH,
  type AccommodationRouteContext,
  replyWithAccommodationError,
  replyWithBadId,
} from './context.js';
import {
  serializeBoardEntry,
  serializeHotelRevenue,
  serializeHotelToday,
  serializeReservation,
} from './serialize.js';

/**
 * The reception's day, and the state of the rooms (docs/modules/
 * accommodation.md, "The front desk" and "The state of a room"; ADR
 * 0024, "Arrivals and departures"):
 *
 *   GET  .../accommodation/front-desk                    who is due, in the house, due out
 *   GET  .../accommodation/room-board                    every room with its status
 *   GET  .../accommodation/room-board/:id                one room with its stays
 *   POST .../accommodation/rooms/:id/housekeeping-status { status }
 *   POST .../accommodation/rooms/:id/out-of-order        { reason }
 *   POST .../accommodation/rooms/:id/return-to-service
 *
 * A room's `status` is one of `occupied`, `inspected`, `clean`, `dirty`,
 * `out-of-order`. It is worked out when the room is read: `occupied`
 * means a guest is checked in to it, and is stored nowhere.
 * `housekeeping-status` sets how clean the room is (`clean`,
 * `inspected`, `dirty`); nothing sets "occupied".
 *
 * Taking a room out of order moves every reservation that holds it to
 * another room of its type and answers with `moved`. If one cannot be
 * moved nothing is changed: `409 RoomHoldsCannotMove` with the
 * reservations in the way (their codes and dates, no names).
 *
 * The three writes answer with the room as it then is. Setting what a
 * room already is answers the same way and changes nothing.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body or id
 *   404 - no such room in this unit
 *   409 - a guest is in the room; the room is out of order, or not in
 *         use; reservations hold it and cannot be moved
 */
const ROOMS = `${ACCOMMODATION_BASE_PATH}/rooms`;
const calendar = (date: Date): string => date.toISOString().slice(0, 10);
/** The periods the Revenue screen offers. */
const revenueQuerySchema = z.object({ nights: z.enum(['7', '28', '90']).optional() }).strict();

export function registerFrontDeskRoutes(
  app: FastifyInstance,
  ctx: AccommodationRouteContext,
): void {
  const preHandler = ctx.guard;
  const { userDb: db, deps } = ctx;

  app.get(`${ACCOMMODATION_BASE_PATH}/front-desk`, { preHandler }, async (request, reply) => {
    const unit = guardedBusinessUnit(request);
    const desk = await withTenantTx(db, (tx) => readFrontDesk(tx, deps, unit.id));
    if (desk === null) {
      return reply.code(404).send({ error: 'business_unit_not_found' });
    }
    return reply.code(200).send({
      // The venue's own calendar date everything here is read for.
      today: calendar(desk.today),
      arrivals: desk.arrivals.map(serializeReservation),
      inHouse: desk.inHouse.map(serializeReservation),
      departures: desk.departures.map(serializeReservation),
      checkedInToday: desk.checkedInToday,
      checkedOutToday: desk.checkedOutToday,
      rooms: desk.rooms,
    });
  });

  // The hotel's day for its Today screen (docs/modules/accommodation.md,
  // "The hotel's day"): figures with room revenue in them, so asked as
  // `figures.read`, not as the reception's read.
  app.get(`${ACCOMMODATION_BASE_PATH}/today`, { preHandler }, async (request, reply) => {
    const unit = guardedBusinessUnit(request);
    const day = await withTenantTx(db, (tx) => readHotelToday(tx, deps, unit.id));
    if (day === null) {
      return reply.code(404).send({ error: 'business_unit_not_found' });
    }
    return reply.code(200).send(serializeHotelToday(day));
  });

  // The hotel's revenue for its Revenue screen (docs/modules/accommodation.md,
  // "The hotel's revenue"): the last 7, 28 or 90 nights (28 when not said),
  // asked as `figures.read` like Today.
  app.get(`${ACCOMMODATION_BASE_PATH}/revenue`, { preHandler }, async (request, reply) => {
    const query = revenueQuerySchema.safeParse(request.query ?? {});
    if (!query.success) {
      return reply.code(400).send({ error: 'invalid_query', issues: query.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const nights = Number(query.data.nights ?? '28') as 7 | 28 | 90;
    const report = await withTenantTx(db, (tx) => readHotelRevenue(tx, deps, unit.id, nights));
    if (report === null) {
      return reply.code(404).send({ error: 'business_unit_not_found' });
    }
    return reply.code(200).send(serializeHotelRevenue(report));
  });

  app.get(`${ACCOMMODATION_BASE_PATH}/room-board`, { preHandler }, async (request, reply) => {
    const unit = guardedBusinessUnit(request);
    const board = await withTenantTx(db, (tx) => readRoomBoard(tx, deps, unit.id));
    if (board === null) {
      return reply.code(404).send({ error: 'business_unit_not_found' });
    }
    return reply
      .code(200)
      .send({ today: calendar(board.today), rooms: board.rooms.map(serializeBoardEntry) });
  });

  app.get(`${ACCOMMODATION_BASE_PATH}/room-board/:id`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'room', path);
    const unit = guardedBusinessUnit(request);
    const room = await withTenantTx(db, (tx) => readRoom(tx, deps, unit.id, path.id));
    if (room === null) {
      return reply.code(404).send({ error: 'room_not_found' });
    }
    return reply.code(200).send({
      today: calendar(room.today),
      room: serializeBoardEntry(room.entry),
      // Its stays, newest first: those it had, and those arriving within two weeks.
      stays: room.stays.map((stay) => ({
        reservationId: stay.id,
        code: formatReservationCode(stay.number),
        guestName: stay.guestName,
        arrival: calendar(stay.arrival),
        departure: calendar(stay.departure),
        status: stay.status,
      })),
    });
  });

  app.post(`${ROOMS}/:id/housekeeping-status`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'room', path);
    const body = parseHousekeepingStatusBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const result = await setRoomHousekeepingStatus(db, deps, {
      businessUnitId: unit.id,
      roomId: path.id,
      status: body.value.status,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeBoardEntry(result.value));
  });

  app.post(`${ROOMS}/:id/out-of-order`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'room', path);
    const body = parseOutOfOrderBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const result = await setRoomOutOfOrder(db, deps, {
      businessUnitId: unit.id,
      roomId: path.id,
      reason: body.value.reason,
    });
    if (!isOk(result)) {
      const e = result.error;
      if (e.kind !== 'RoomHoldsCannotMove') return replyWithAccommodationError(reply, e);
      // The reservations in the way by their codes, as people say them.
      return replyWithAccommodationError(reply, {
        ...e,
        reservations: e.reservations.map((r) => ({
          ...r,
          code: formatReservationCode(r.number),
        })),
      });
    }
    return reply.code(200).send({
      room: serializeBoardEntry(result.value.room),
      moved: result.value.moved.map((move) => ({
        reservationId: move.id,
        code: formatReservationCode(move.number),
        toRoomNumber: move.toRoomNumber,
      })),
    });
  });

  app.post(`${ROOMS}/:id/return-to-service`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'room', path);
    const unit = guardedBusinessUnit(request);
    const result = await returnRoomToService(db, deps, {
      businessUnitId: unit.id,
      roomId: path.id,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeBoardEntry(result.value));
  });
}
