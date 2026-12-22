import {
  type ReservationInTheWay,
  changeReservationDates,
  changeReservationRoom,
  changeReservationStatus,
  changeReservationTerms,
  checkInGuest,
  checkOutGuest,
  createReservation,
  findReservationDetails,
  formatReservationCode,
  listReservations,
  readBookingOptions,
  readRoomChoices,
  searchReservations,
  updateReservation,
} from '@bi/accommodation';
import { isOk, parseRoomReservationId } from '@bi/core';
import { withTenantTx } from '@bi/db';
import type { FastifyInstance } from 'fastify';
import { encodeCursor } from '../../cursors.js';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { parseIdParam } from '../../validation/accommodation/lists.js';
import {
  parseCheckInBody,
  parseCheckOutBody,
  parseCreateReservationBody,
  parseDatesBody,
  parseListReservationsQuery,
  parseRoomBody,
  parseStatusBody,
  parseTermsBody,
  parseUpdateReservationBody,
} from '../../validation/accommodation/reservations.js';
import {
  ACCOMMODATION_BASE_PATH,
  type AccommodationRouteContext,
  replyWithAccommodationError,
  replyWithBadId,
} from './context.js';
import {
  serializeRatePlan,
  serializeReservation,
  serializeRoom,
  serializeRoomType,
} from './serialize.js';

/**
 * Reservations, and what the reception reads to make and place them
 * (docs/modules/accommodation.md; ADR 0024):
 *
 *   GET  .../accommodation/booking-options              room types, rate plans, channels
 *   GET  .../accommodation/reservations                 ?from, to, status, cursor, limit
 *   GET  .../accommodation/reservations?search=         any stay by name, number or room; cursor, limit
 *   GET  .../accommodation/reservations/:id
 *   POST .../accommodation/reservations
 *   POST .../accommodation/reservations/:id/confirm | cancel | no-show   { note? }
 *   POST .../accommodation/reservations/:id/check-in    { roomId?, note? }
 *   POST .../accommodation/reservations/:id/check-out   { note?, unpaidReason? }
 *   GET  .../accommodation/reservations/:id/room-choices
 *   POST .../accommodation/reservations/:id/room        { roomId }
 *   POST .../accommodation/reservations/:id/dates       { arrival?, departure? }
 *   POST .../accommodation/reservations/:id/terms       { price, roomTypeId?, ratePlanId?, roomId? }
 *   PATCH .../accommodation/reservations/:id            { guestName?, guestEmail?, guestPhone?, adults?, children? }
 *
 * A reservation is `{ clientRequestId, guestName, guestEmail?,
 * guestPhone?, adults, children?, roomTypeId, roomId?, arrival,
 * departure, ratePlanId, channel?, requests? }`. It carries no price:
 * the price per night is worked out here and comes back on it. A room
 * of the type is held at once; with no room free for every night it is
 * refused, `409 NoRoomFree`.
 *
 * `clientRequestId` is a UUID the client makes up per request and sends
 * again unchanged when it repeats one: a new reservation answers 201, a
 * repeat 200 with the same reservation and `"repeated": true`.
 *
 * Dates are `YYYY-MM-DD`. `from` and `to` are both inclusive and list
 * the reservations that touch the range; `status` takes several values,
 * comma-separated. Cancelled reservations and no-shows are listed
 * unless `status` leaves them out.
 *
 * Check-in puts the guest in the house, in the room the reservation
 * holds or in another ready room of its type named in the body; the
 * room must be clean or inspected, in service and empty. Check-out
 * closes the stay and leaves the room dirty. Neither registers the
 * guest with anyone: that is a later slice (ADR 0024). Asked again,
 * each answers with the reservation as it is.
 *
 * **A stay with something to pay is ended by paying its bill**
 * (`POST .../bill/pay`, see bill.ts), not by check-out, which answers
 * `409 BillNotSettled` with what is `owed`. A guest who leaves without
 * paying at the desk (a company's stay, a dispute) is checked out with
 * `unpaidReason`; the stay is then listed by `GET .../unpaid-stays`
 * until it is invoiced.
 *
 * `room-choices` are the rooms a reservation could be moved or checked
 * in to, the held one first, each with the `status` it shows now and
 * whether it is `ready` for a guest.
 *
 * **Changing a stay** (ADR 0024, "Changing a stay"). `dates` moves a
 * reservation that has not arrived, and lets a guest in the house stay
 * longer or leave earlier; a date left out stays as it is. The answer
 * is the reservation, with `movedFromRoom`: the number of the room it
 * held before when the new nights took it to another, otherwise `null`.
 * A guest in the house whose room is held by others for a new night is
 * answered `409 StayRoomTaken` with `inTheWay`, each reservation's
 * `code`, `number`, `arrival` and `departure` and never a guest's name. `PATCH`
 * corrects the guest: only the fields sent, `null` clears the e-mail or
 * the phone, and an empty body answers the reservation as it is. The
 * price, the room type and the rate plan are not among them.
 *
 * Whoever is signed in may do all of this until the server has roles.
 * The answers carry the guest's name and contact; nothing here logs
 * them.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body, query, id or cursor; dates that are no stay
 *   404 - no such reservation, room, room type or rate plan in this unit
 *   409 - no room free; the room asked for is held, inactive or of
 *         another type; too many guests for the type; an arrival in the
 *         past; a room type or rate plan that is inactive; a change of
 *         status that the reservation's status does not allow; a
 *         check-in before the arrival date or with no night left, or
 *         into a room that is dirty, occupied or out of order; a change
 *         of a stay that is over, of the arrival of a guest in the
 *         house, to a departure in the past, onto nights the guest's
 *         room is held for, or to fewer people than are entered on it
 */
const BASE = `${ACCOMMODATION_BASE_PATH}/reservations`;

export function registerReservationRoutes(
  app: FastifyInstance,
  ctx: AccommodationRouteContext,
): void {
  const preHandler = ctx.guard;
  const { userDb: db, deps } = ctx;

  app.get(`${ACCOMMODATION_BASE_PATH}/booking-options`, { preHandler }, async (request, reply) => {
    const unit = guardedBusinessUnit(request);
    const options = await withTenantTx(db, (tx) => readBookingOptions(tx, unit.id));
    return reply.code(200).send({
      roomTypes: options.roomTypes.map(serializeRoomType),
      ratePlans: options.ratePlans.map(serializeRatePlan),
      channels: options.channels,
    });
  });

  app.get(BASE, { preHandler }, async (request, reply) => {
    const parsed = parseListReservationsQuery(request.query);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidQuery':
          return reply.code(400).send({ error: 'invalid_query', issues: e.issues });
        case 'InvalidStatus':
          return reply.code(400).send({ error: 'invalid_status', value: e.value });
        case 'InvalidRange':
          return reply.code(400).send({ error: 'invalid_range' });
        case 'SearchTakesNoFilters':
          return reply
            .code(400)
            .send({ error: 'invalid_query', reason: 'search_takes_no_filters' });
        case 'InvalidCursor':
          return reply.code(400).send({ error: 'invalid_cursor', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);
    const { filters, search, cursor, limit } = parsed.value;
    // With `search`: any stay by name, number or room, the newest arrival first.
    const page = await withTenantTx(db, (tx) =>
      search === undefined
        ? listReservations(tx, unit.id, filters, cursor, limit)
        : searchReservations(tx, unit.id, search, cursor, limit),
    );
    return reply.code(200).send({
      reservations: page.reservations.map(serializeReservation),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get(`${BASE}/:id`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const unit = guardedBusinessUnit(request);
    const details = await withTenantTx(db, (tx) => findReservationDetails(tx, unit.id, path.id));
    if (details === null) {
      return reply.code(404).send({ error: 'reservation_not_found' });
    }
    return reply.code(200).send(serializeReservation(details));
  });

  app.post(BASE, { preHandler }, async (request, reply) => {
    const body = parseCreateReservationBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidClientRequestId':
          return reply.code(400).send({ error: 'invalid_client_request_id' });
        case 'InvalidRoomTypeId':
          return reply.code(400).send({ error: 'invalid_room_type_id', details: e.details });
        case 'InvalidRoomId':
          return reply.code(400).send({ error: 'invalid_room_id', details: e.details });
        case 'InvalidRatePlanId':
          return reply.code(400).send({ error: 'invalid_rate_plan_id', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);
    const result = await createReservation(db, deps, { businessUnitId: unit.id, ...body.value });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply
      .code(result.value.repeated ? 200 : 201)
      .send({ ...serializeReservation(result.value), repeated: result.value.repeated });
  });

  for (const [action, status] of [
    ['confirm', 'confirmed'],
    ['cancel', 'cancelled'],
    ['no-show', 'no-show'],
  ] as const) {
    app.post(`${BASE}/:id/${action}`, { preHandler }, async (request, reply) => {
      const path = parseIdParam(request.params, parseRoomReservationId);
      if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
      const body = parseStatusBody(request.body);
      if (!isOk(body)) {
        return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
      }
      const unit = guardedBusinessUnit(request);
      const result = await changeReservationStatus(db, deps, {
        businessUnitId: unit.id,
        id: path.id,
        status,
        ...body.value,
      });
      if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
      return reply.code(200).send(serializeReservation(result.value));
    });
  }

  app.post(`${BASE}/:id/check-in`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const body = parseCheckInBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      return e.kind === 'InvalidBody'
        ? reply.code(400).send({ error: 'invalid_body', issues: e.issues })
        : reply.code(400).send({ error: 'invalid_room_id', details: e.details });
    }
    const unit = guardedBusinessUnit(request);
    const result = await checkInGuest(db, deps, {
      businessUnitId: unit.id,
      id: path.id,
      ...body.value,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeReservation(result.value));
  });

  app.post(`${BASE}/:id/check-out`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const body = parseCheckOutBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const result = await checkOutGuest(db, deps, {
      businessUnitId: unit.id,
      id: path.id,
      ...body.value,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeReservation(result.value));
  });

  app.get(`${BASE}/:id/room-choices`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const unit = guardedBusinessUnit(request);
    const choices = await withTenantTx(db, (tx) => readRoomChoices(tx, deps, unit.id, path.id));
    if (!isOk(choices)) return replyWithAccommodationError(reply, choices.error);
    return reply.code(200).send({
      // The room it holds, and the rooms of its type that are free for
      // its nights. A reading: one of them can be taken before the move.
      rooms: choices.value.map((choice) => ({
        ...serializeRoom(choice.room),
        held: choice.held,
        status: choice.status,
        ready: choice.ready,
      })),
    });
  });

  app.post(`${BASE}/:id/room`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const body = parseRoomBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      return e.kind === 'InvalidBody'
        ? reply.code(400).send({ error: 'invalid_body', issues: e.issues })
        : reply.code(400).send({ error: 'invalid_room_id', details: e.details });
    }
    const unit = guardedBusinessUnit(request);
    const result = await changeReservationRoom(db, deps, {
      businessUnitId: unit.id,
      id: path.id,
      roomId: body.value.roomId,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeReservation(result.value));
  });

  app.post(`${BASE}/:id/dates`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const body = parseDatesBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const result = await changeReservationDates(db, deps, {
      businessUnitId: unit.id,
      id: path.id,
      ...body.value,
    });
    if (!isOk(result)) {
      const e = result.error;
      if (e.kind !== 'StayRoomTaken') return replyWithAccommodationError(reply, e);
      // The reservations in the way by their codes, as people say them.
      const inTheWay: (ReservationInTheWay & { code: string })[] = e.inTheWay.map((r) => ({
        ...r,
        code: formatReservationCode(r.number),
      }));
      return replyWithAccommodationError(reply, { ...e, inTheWay });
    }
    return reply.code(200).send({
      ...serializeReservation(result.value),
      movedFromRoom: result.value.movedFromRoom,
    });
  });

  // The room type, the plan and the price of a reservation that has not
  // arrived: an upgrade at the desk, a booking changed by phone. `price`
  // is `keep` or `new`; an amount is never sent.
  app.post(`${BASE}/:id/terms`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const body = parseTermsBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidRoomTypeId':
          return reply.code(400).send({ error: 'invalid_room_type_id', details: e.details });
        case 'InvalidRatePlanId':
          return reply.code(400).send({ error: 'invalid_rate_plan_id', details: e.details });
        case 'InvalidRoomId':
          return reply.code(400).send({ error: 'invalid_room_id', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);
    const result = await changeReservationTerms(db, deps, {
      businessUnitId: unit.id,
      id: path.id,
      ...body.value,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send({
      ...serializeReservation(result.value),
      movedFromRoom: result.value.movedFromRoom,
    });
  });

  app.patch(`${BASE}/:id`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const body = parseUpdateReservationBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const result = await updateReservation(db, deps, {
      businessUnitId: unit.id,
      id: path.id,
      fields: body.value,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeReservation(result.value));
  });
}
