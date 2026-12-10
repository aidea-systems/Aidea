import {
  addStayCharge,
  getBillSettings,
  moveBillLines,
  readGuestBill,
  removeStayCharge,
  setBillSettings,
} from '@bi/accommodation';
import { isOk, parseRoomReservationId } from '@bi/core';
import { withTenantTx } from '@bi/db';
import type { FastifyInstance } from 'fastify';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import {
  parseBillSettingsBody,
  parseChargeBody,
  parseChargePath,
  parseRemoveChargeBody,
  parseSplitBody,
} from '../../validation/accommodation/bill.js';
import { parseIdParam } from '../../validation/accommodation/lists.js';
import {
  ACCOMMODATION_BASE_PATH,
  type AccommodationRouteContext,
  replyWithAccommodationError,
  replyWithBadId,
} from './context.js';
import { serializeBillSettings, serializeGuestBill } from './serialize.js';

/**
 * The guest's bill: what a stay owes (docs/modules/accommodation.md,
 * "The guest's bill"; ADR 0025):
 *
 *   GET  .../accommodation/reservations/:id/bill
 *   POST .../accommodation/reservations/:id/bill/charges
 *          { clientRequestId, department, description, amount, bill? }
 *   POST .../accommodation/reservations/:id/bill/charges/:chargeId/remove   { reason }
 *   POST .../accommodation/reservations/:id/bill/split   { lines, bill }
 *   GET  .../accommodation/bill-settings                 404 until they are set
 *   PUT  .../accommodation/bill-settings
 *          { roomTaxClassId, departmentTaxClasses?, touristTax: { summer, winter, currency } }
 *
 * **Nothing here is an invoice.** A bill has no number, is not sent to
 * the tax authority and posts nothing to the ledger, and no payment can
 * be recorded on it. Paying is a later step, through the till.
 *
 * A bill is worked out when it is read: a room night and its tourist
 * tax for every night charged, and the charges added by hand. Every
 * amount is a whole number of minor units in the bill's currency with
 * VAT in it. A charge's `amount` is sent the same way, and carries no
 * tax rate: the department's tax class in the venue's settings says
 * which applies.
 *
 * `clientRequestId` is a UUID the client makes up per charge and sends
 * again unchanged when it repeats one: a new charge answers 201, a
 * repeat 200 with `"repeated": true` and nothing added.
 *
 * A charge is never changed or deleted. `remove` writes a second line
 * with the amount negated and the reason; both stay on the bill.
 *
 * `split` moves lines, named by their `key`, to bill 2 or back to
 * bill 1: all of them or none.
 *
 * Every write answers with the bill as it then is. The bill carries
 * the guest's name; nothing here logs it.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body or id; an amount that is not more than zero
 *   404 - no such reservation, charge or tax class in this unit; no
 *         bill settings yet (GET bill-settings)
 *   409 - the venue has no bill settings, or in another currency; the
 *         guest is not in the house; the department has no tax class;
 *         the charge was taken off already, or is itself a removal; a
 *         line that is not on the bill; a tax class that is inactive
 */
const BILL = `${ACCOMMODATION_BASE_PATH}/reservations/:id/bill`;
const SETTINGS = `${ACCOMMODATION_BASE_PATH}/bill-settings`;

export function registerBillRoutes(app: FastifyInstance, ctx: AccommodationRouteContext): void {
  const preHandler = ctx.guard;
  const { userDb: db, deps } = ctx;

  app.get(BILL, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const unit = guardedBusinessUnit(request);
    const bill = await withTenantTx(db, (tx) => readGuestBill(tx, deps, unit.id, path.id));
    if (!isOk(bill)) return replyWithAccommodationError(reply, bill.error);
    return reply.code(200).send(serializeGuestBill(bill.value));
  });

  app.post(`${BILL}/charges`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const body = parseChargeBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      return e.kind === 'InvalidBody'
        ? reply.code(400).send({ error: 'invalid_body', issues: e.issues })
        : reply.code(400).send({ error: 'invalid_client_request_id' });
    }
    const unit = guardedBusinessUnit(request);
    const result = await addStayCharge(db, deps, {
      businessUnitId: unit.id,
      reservationId: path.id,
      ...body.value,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply
      .code(result.value.repeated ? 200 : 201)
      .send({ ...serializeGuestBill(result.value), repeated: result.value.repeated });
  });

  app.post(`${BILL}/charges/:chargeId/remove`, { preHandler }, async (request, reply) => {
    const path = parseChargePath(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_id') {
      return reply.code(400).send({ error: `invalid_${path.entity}_id`, details: path.details });
    }
    const body = parseRemoveChargeBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const result = await removeStayCharge(db, deps, {
      businessUnitId: unit.id,
      reservationId: path.id,
      chargeId: path.chargeId,
      reason: body.value.reason,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeGuestBill(result.value));
  });

  app.post(`${BILL}/split`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const body = parseSplitBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const result = await moveBillLines(db, deps, {
      businessUnitId: unit.id,
      reservationId: path.id,
      ...body.value,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeGuestBill(result.value));
  });

  app.get(SETTINGS, { preHandler }, async (request, reply) => {
    const unit = guardedBusinessUnit(request);
    const settings = await withTenantTx(db, (tx) => getBillSettings(tx, unit.id));
    if (settings === null) {
      return reply.code(404).send({ error: 'bill_settings_not_found' });
    }
    return reply.code(200).send(serializeBillSettings(settings));
  });

  app.put(SETTINGS, { preHandler }, async (request, reply) => {
    const body = parseBillSettingsBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidCurrency':
          return reply.code(400).send({ error: 'invalid_currency', details: e.details });
        case 'InvalidTaxClassId':
          return reply.code(400).send({ error: 'invalid_tax_class_id', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);
    const result = await setBillSettings(db, deps, { businessUnitId: unit.id, ...body.value });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeBillSettings(result.value));
  });
}
