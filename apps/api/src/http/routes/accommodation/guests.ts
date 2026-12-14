import {
  COUNTRIES,
  DOCUMENT_TYPES,
  GUEST_SEXES,
  TAX_EXEMPTIONS,
  addStayGuest,
  listStayGuests,
  readStaysToRegister,
  removeStayGuest,
  retryGuestReports,
  updateStayGuest,
} from '@bi/accommodation';
import { isOk, parseRoomReservationId } from '@bi/core';
import { withTenantTx } from '@bi/db';
import type { FastifyInstance } from 'fastify';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import {
  parseAddGuestBody,
  parseGuestPath,
  parseUpdateGuestBody,
} from '../../validation/accommodation/guests.js';
import { parseIdParam } from '../../validation/accommodation/lists.js';
import {
  ACCOMMODATION_BASE_PATH,
  type AccommodationRouteContext,
  replyWithAccommodationError,
  replyWithBadId,
} from './context.js';
import { serializeGuestsOfStay, serializeStayToRegister } from './serialize.js';

/**
 * The guests of a stay: the people who sleep in the hotel on a
 * reservation (docs/modules/accommodation.md, "The guests of a stay";
 * ADR 0027):
 *
 *   GET   .../accommodation/guest-options
 *   GET   .../accommodation/reservations/:id/guests
 *   POST  .../accommodation/reservations/:id/guests                  the particulars
 *   PATCH .../accommodation/reservations/:id/guests/:guestId         any of them
 *   POST  .../accommodation/reservations/:id/guests/:guestId/remove
 *   POST  .../accommodation/reservations/:id/guests/report           send what is pending again
 *   GET   .../accommodation/stays-to-register
 *
 * A guest is `givenName`, `surname`, `sex`, `dateOfBirth` (YYYY-MM-DD),
 * `countryOfBirth`, `cityOfBirth`, `citizenship`, `countryOfResidence`,
 * `cityOfResidence`, `residenceAddress` (optional), `documentType`,
 * `documentNumber`, and `taxExemption` (optional): what the reception
 * reads from an identity document. Countries are three-letter ISO
 * codes. **No copy of a document is taken; there is no route for one.**
 *
 * Every answer that lists guests also says how many people the
 * reservation expects and how many are still missing, and for each
 * guest where their two reports to eVisitor stand (`reports`). Reports
 * are made after the commit of what made them due (check-in, a guest
 * entered on a stay in the house, check-out) and never refuse anything;
 * one that did not go through stays pending and is sent again by
 * `.../report`. **While the mode is `simulated`, nothing reaches
 * eVisitor.** Check-in does not
 * wait for them: `stays-to-register` lists the stays in the house, and
 * those that left in the last seven days, whose guests are not all
 * entered.
 *
 * **Everything here is personal data.** A refusal says which field is
 * wrong and why, never what was sent, and nothing is logged.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body or id; a field that cannot be (`InvalidGuest`)
 *   404 - no such reservation in this unit; no such guest on it
 *   409 - the reservation was cancelled or is a no-show; the stay has
 *         as many guests as a room can sleep; the same document is
 *         already on the stay; the document number was erased; the
 *         guest was reported and cannot be taken off
 */
const GUESTS = `${ACCOMMODATION_BASE_PATH}/reservations/:id/guests`;

export function registerGuestRoutes(app: FastifyInstance, ctx: AccommodationRouteContext): void {
  const preHandler = ctx.guard;
  const { userDb: db, deps } = ctx;

  // What a form offers. The same for every venue; under the venue's
  // path because only someone who may enter guests there has a use for it.
  app.get(`${ACCOMMODATION_BASE_PATH}/guest-options`, { preHandler }, async (_request, reply) =>
    reply.code(200).send({
      countries: COUNTRIES.map(([alpha3, alpha2]) => ({ code: alpha3, alpha2 })),
      sexes: GUEST_SEXES,
      documentTypes: DOCUMENT_TYPES,
      taxExemptions: TAX_EXEMPTIONS,
    }),
  );

  app.get(
    `${ACCOMMODATION_BASE_PATH}/stays-to-register`,
    { preHandler },
    async (request, reply) => {
      const unit = guardedBusinessUnit(request);
      const stays = await withTenantTx(db, (tx) => readStaysToRegister(tx, deps, unit.id));
      // The guard has just read the unit; `null` means it vanished in between.
      if (stays === null) return reply.code(404).send({ error: 'business_unit_not_found' });
      return reply.code(200).send({ stays: stays.map(serializeStayToRegister) });
    },
  );

  app.get(GUESTS, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const unit = guardedBusinessUnit(request);
    const guests = await withTenantTx(db, (tx) => listStayGuests(tx, unit.id, path.id));
    if (guests === null) return reply.code(404).send({ error: 'reservation_not_found' });
    return reply.code(200).send(serializeGuestsOfStay(guests));
  });

  app.post(GUESTS, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const body = parseAddGuestBody(request.body);
    if (!isOk(body))
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    const unit = guardedBusinessUnit(request);
    const result = await addStayGuest(db, deps, {
      businessUnitId: unit.id,
      reservationId: path.id,
      particulars: body.value,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply
      .code(201)
      .send({ guestId: result.value.guest.id, ...serializeGuestsOfStay(result.value) });
  });

  app.patch(`${GUESTS}/:guestId`, { preHandler }, async (request, reply) => {
    const path = parseGuestPath(request.params);
    if (path.kind !== 'ok')
      return replyWithBadId(reply, path.kind === 'invalid_id' ? path.entity : '', path);
    const body = parseUpdateGuestBody(request.body);
    if (!isOk(body))
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    const unit = guardedBusinessUnit(request);
    const result = await updateStayGuest(db, deps, {
      businessUnitId: unit.id,
      reservationId: path.id,
      guestId: path.guestId,
      fields: body.value,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply
      .code(200)
      .send({ guestId: result.value.guest.id, ...serializeGuestsOfStay(result.value) });
  });

  // Send again what is pending for a stay's guests. Safe to repeat.
  app.post(`${GUESTS}/report`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const unit = guardedBusinessUnit(request);
    const found = await withTenantTx(db, (tx) => listStayGuests(tx, unit.id, path.id));
    if (found === null) return reply.code(404).send({ error: 'reservation_not_found' });
    const run = await retryGuestReports(db, deps, {
      businessUnitId: unit.id,
      reservationId: path.id,
    });
    const guests = await withTenantTx(db, (tx) => listStayGuests(tx, unit.id, path.id));
    if (guests === null) return reply.code(404).send({ error: 'reservation_not_found' });
    return reply.code(200).send({ ...serializeGuestsOfStay(guests), run });
  });

  app.post(`${GUESTS}/:guestId/remove`, { preHandler }, async (request, reply) => {
    const path = parseGuestPath(request.params);
    if (path.kind !== 'ok')
      return replyWithBadId(reply, path.kind === 'invalid_id' ? path.entity : '', path);
    const unit = guardedBusinessUnit(request);
    const result = await removeStayGuest(db, deps, {
      businessUnitId: unit.id,
      reservationId: path.id,
      guestId: path.guestId,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeGuestsOfStay(result.value));
  });
}
