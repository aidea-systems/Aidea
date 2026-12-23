import {
  addStayCharge,
  cancelStayInvoice,
  getBillSettings,
  moveBillLines,
  payStayBill,
  readGuestBill,
  readUnpaidStays,
  removeStayCharge,
  setBillSettings,
} from '@bi/accommodation';
import { isOk, parseRoomReservationId } from '@bi/core';
import { withTenantTx } from '@bi/db';
import type { FastifyInstance } from 'fastify';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { readStaffSessionToken } from '../../lib/staff-session-header.js';
import {
  parseBillQuery,
  parseBillSettingsBody,
  parseCancelInvoiceBody,
  parseChargeBody,
  parseChargePath,
  parseInvoicePath,
  parsePayBody,
  parseRemoveChargeBody,
  parseSplitBody,
} from '../../validation/accommodation/bill.js';
import { parseIdParam } from '../../validation/accommodation/lists.js';
import { replyWithCancelError, replyWithIssueDocumentError } from '../till/receipts.js';
import {
  ACCOMMODATION_BASE_PATH,
  type AccommodationRouteContext,
  replyWithAccommodationError,
  replyWithBadId,
} from './context.js';
import {
  serializeBillSettings,
  serializeGuestBill,
  serializeStayInvoice,
  serializeUnpaidStay,
} from './serialize.js';

/**
 * The guest's bill: what a stay owes (docs/modules/accommodation.md,
 * "The guest's bill"; ADR 0025):
 *
 *   GET  .../accommodation/reservations/:id/bill   ?leavingNow=true: as it is paid if the guest leaves now
 *   POST .../accommodation/reservations/:id/bill/charges
 *          { clientRequestId, department, description, amount, bill? }
 *   POST .../accommodation/reservations/:id/bill/charges/:chargeId/remove   { reason }
 *   POST .../accommodation/reservations/:id/bill/split   { lines, bill }
 *   POST .../accommodation/reservations/:id/bill/pay
 *          { clientRequestId, bill, paymentMethod, tillRegisterId,
 *            expectedTotal?, buyer?: { name, address, oib } }
 *          header x-staff-session
 *   POST .../accommodation/reservations/:id/bill/invoices/:invoiceId/cancel
 *          { clientRequestId, reason }    header x-staff-session
 *   GET  .../accommodation/unpaid-stays
 *   GET  .../accommodation/bill-settings                 404 until they are set
 *   PUT  .../accommodation/bill-settings
 *          { roomTaxClassId, departmentTaxClasses?, touristTaxAccountId?,
 *            touristTax: { summer, winter, currency } }
 *
 * **A bill is not an invoice.** It has no number, is not sent to the
 * tax authority and posts nothing to the ledger. Its invoice is a
 * receipt of the till, issued when the bill is paid (ADR 0025).
 *
 * `pay` takes the payment of one of a stay's bills, whole, in cash or
 * by card: the till issues the receipt at the reception's register, a
 * guest still in the house is checked out, and the invoice is recorded,
 * together or not at all. No amount is sent. Who takes the payment is
 * the staff session in `x-staff-session`, as at the till: the receipt
 * carries that person's name and OIB. It answers with the bill as it
 * then is and the `invoice`; 201 for a new payment, 200 with
 * `"repeated": true` for a request sent again. A refusal by the till
 * (no open shift on the register, no valid staff session, a person
 * without an OIB) is answered as the till's own routes answer it, and
 * nothing was written: the guest is still in the house. A bill with
 * its invoice no longer moves: no charge comes off it and no line goes
 * to or from it.
 *
 * `cancel` takes an invoice back: the till issues the cancellation on
 * the register that issued the invoice, by whoever is logged in under
 * `x-staff-session`, and the invoice is marked. The bill is then open
 * again, to be corrected and paid anew; the stay stays checked out and
 * is among the unpaid stays meanwhile. It answers with the bill as it
 * then is and the `invoice` with its `cancellation`; 201 for a new
 * cancellation, 200 with `"repeated": true` for a request sent again.
 * A refusal by the till is answered as the till's own routes answer
 * it, and nothing was written.
 *
 * A charge can be added after check-out too, onto a bill with no
 * standing invoice.
 *
 * `unpaid-stays` are the stays that ended with something still to
 * invoice, the one that left first at the top.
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
 *   403 - `staff_session_not_valid` (pay, cancel): nobody is logged in
 *         under that token. Never 401, which would mean the sign-in
 *         itself.
 *   404 - no such reservation, charge, invoice, tax class or till
 *         register in this unit; no bill settings yet (GET
 *         bill-settings)
 *   409 - the venue has no bill settings, or in another currency; the
 *         guest is not in the house; the department has no tax class;
 *         the charge was taken off already, or is itself a removal; a
 *         line that is not on the bill; a tax class that is inactive;
 *         the bill has its invoice, has nothing on it, or is of a stay
 *         that has not begun; the tourist tax has no account; the
 *         invoice is cancelled already; the till refuses the receipt
 *         or the cancellation
 */
const BILL = `${ACCOMMODATION_BASE_PATH}/reservations/:id/bill`;
const SETTINGS = `${ACCOMMODATION_BASE_PATH}/bill-settings`;
const UNPAID = `${ACCOMMODATION_BASE_PATH}/unpaid-stays`;

export function registerBillRoutes(app: FastifyInstance, ctx: AccommodationRouteContext): void {
  const preHandler = ctx.guard;
  const { userDb: db, deps } = ctx;

  app.get(BILL, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const query = parseBillQuery(request.query);
    if (!isOk(query)) {
      return reply.code(400).send({ error: 'invalid_query', issues: query.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const bill = await withTenantTx(db, (tx) =>
      readGuestBill(tx, deps, unit.id, path.id, query.value),
    );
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

  app.post(`${BILL}/pay`, { preHandler }, async (request, reply) => {
    const token = readStaffSessionToken(request);
    if (token === null) {
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    }
    const path = parseIdParam(request.params, parseRoomReservationId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'reservation', path);
    const body = parsePayBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidClientRequestId':
          return reply.code(400).send({ error: 'invalid_client_request_id' });
        case 'InvalidTillRegisterId':
          return reply.code(400).send({ error: 'invalid_till_register_id', details: e.details });
        case 'InvalidBuyerOib':
          // The reason only: the OIB that was typed is never sent back.
          return reply.code(400).send({ error: 'invalid_buyer_oib', reason: e.reason });
      }
    }
    const unit = guardedBusinessUnit(request);
    const result = await payStayBill(db, deps, {
      businessUnitId: unit.id,
      reservationId: path.id,
      staffSessionToken: token,
      ...body.value,
    });
    if (!isOk(result)) {
      // The till's refusal, answered as the till's own routes would.
      return result.error.kind === 'ReceiptRefused'
        ? replyWithIssueDocumentError(reply, result.error.error)
        : replyWithAccommodationError(reply, result.error);
    }
    const paid = result.value;
    if (paid.fiscalizationFault !== null) {
      // The receipt is committed and `pending`. Say so in the log; the
      // answer below is still the payment.
      request.log.error(
        {
          err: paid.fiscalizationFault.error,
          receiptId: paid.invoice.receiptId,
          reservationId: path.id,
        },
        'Stay bill paid, but the fiscalization of its receipt could not be attempted or recorded',
      );
    }
    return reply.code(paid.repeated ? 200 : 201).send({
      ...serializeGuestBill(paid),
      invoice: serializeStayInvoice(paid.invoice),
      repeated: paid.repeated,
    });
  });

  app.post(`${BILL}/invoices/:invoiceId/cancel`, { preHandler }, async (request, reply) => {
    const token = readStaffSessionToken(request);
    if (token === null) {
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    }
    const path = parseInvoicePath(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_id') {
      return reply.code(400).send({ error: `invalid_${path.entity}_id`, details: path.details });
    }
    const body = parseCancelInvoiceBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      return e.kind === 'InvalidBody'
        ? reply.code(400).send({ error: 'invalid_body', issues: e.issues })
        : reply.code(400).send({ error: 'invalid_client_request_id' });
    }
    const unit = guardedBusinessUnit(request);
    const result = await cancelStayInvoice(db, deps, {
      businessUnitId: unit.id,
      reservationId: path.id,
      invoiceId: path.invoiceId,
      staffSessionToken: token,
      ...body.value,
    });
    if (!isOk(result)) {
      // The till's refusal, answered as the till's own routes would.
      return result.error.kind === 'CancellationRefused'
        ? replyWithCancelError(reply, result.error.error)
        : replyWithAccommodationError(reply, result.error);
    }
    const cancelled = result.value;
    if (cancelled.fiscalizationFault !== null) {
      // The cancellation is committed and `pending`. Say so in the log;
      // the answer below is still the cancellation.
      request.log.error(
        {
          err: cancelled.fiscalizationFault.error,
          receiptId: cancelled.invoice.cancellation?.receiptId,
          reservationId: path.id,
        },
        'Stay invoice cancelled, but the fiscalization of the cancellation could not be attempted or recorded',
      );
    }
    return reply.code(cancelled.repeated ? 200 : 201).send({
      ...serializeGuestBill(cancelled),
      invoice: serializeStayInvoice(cancelled.invoice),
      repeated: cancelled.repeated,
    });
  });

  app.get(UNPAID, { preHandler }, async (request, reply) => {
    const unit = guardedBusinessUnit(request);
    const stays = await withTenantTx(db, (tx) => readUnpaidStays(tx, deps, unit.id));
    return reply.code(200).send({ stays: stays.map(serializeUnpaidStay) });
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
        case 'InvalidAccountId':
          return reply.code(400).send({ error: 'invalid_account_id', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);
    const result = await setBillSettings(db, deps, { businessUnitId: unit.id, ...body.value });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeBillSettings(result.value));
  });
}
