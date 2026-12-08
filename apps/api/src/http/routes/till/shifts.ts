import { type Money, isOk } from '@bi/core';
import { withTenantTx } from '@bi/db';
import {
  type TillShift,
  type TillShiftTotals,
  closeTillShift,
  computeTillShiftTotals,
  findOpenTillShift,
  findTillRegisterById,
  findTillShiftById,
  listTillShifts,
  openTillShift,
} from '@bi/till';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { encodeCursor } from '../../cursors.js';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { readStaffSessionToken } from '../../lib/staff-session-header.js';
import { bigintToSafeNumber } from '../../serialize/bigint.js';
import { parseTillRegisterIdPathParam } from '../../validation/till/registers.js';
import {
  parseCloseShiftBody,
  parseListShiftsQuery,
  parseOpenShiftBody,
  parseShiftIdPathParam,
} from '../../validation/till/shifts.js';
import { TILL_BASE_PATH, type TillRouteContext, replyWithUnitError } from './context.js';

/**
 * Till shifts of a business unit (docs/modules/till.md, "TillShift"):
 * from counting a register's drawer in, to counting it out.
 *
 *   POST .../till/registers/:id/shifts          open one, with the float
 *   GET  .../till/registers/:id/shifts/current  the open one, with totals
 *   POST .../till/shifts/:id/close              close it, with the count
 *   GET  .../till/shifts                        newest first;
 *                                               tillRegisterId, status
 *   GET  .../till/shifts/:id                    with totals
 *
 * These are till shifts, about a drawer. A shift of the staff rota is
 * another thing and is not here.
 *
 * Opening and closing say who does it with the header `x-staff-session`,
 * like a sale. Cash is integer minor units of the shift's `currency`:
 * `{ "openingFloat": 5000 }`, `{ "countedCash": 6130, "note": "..." }`.
 * The note is required when the count differs from `expectedCash`;
 * without it the close answers 409 with both amounts, and the same
 * count is sent again with a note.
 *
 * A shift read by itself comes with `totals`: what its receipts add up
 * to. A closed shift is never changed, so there is no PATCH.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body, query, id or cursor
 *   403 - `staff_session_not_valid`. Never 401.
 *   404 - no such shift or register in this unit; no open shift on the
 *         register (`no_open_shift`)
 *   409 - the register already has an open shift; the shift is already
 *         closed; the count differs and there is no note; the till is
 *         not set up or the register cannot be sold from
 */
const REGISTER_SHIFTS = `${TILL_BASE_PATH}/registers/:id/shifts`;
const SHIFTS = `${TILL_BASE_PATH}/shifts`;

export function registerTillShiftRoutes(app: FastifyInstance, ctx: TillRouteContext): void {
  const preHandler = ctx.guard;

  app.post(REGISTER_SHIFTS, { preHandler }, async (request, reply) => {
    const token = readStaffSessionToken(request);
    if (token === null) {
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    }
    const path = parseTillRegisterIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadRegisterId(reply, path);
    const body = parseOpenShiftBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);

    const result = await openTillShift(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      staffSessionToken: token,
      tillRegisterId: path.id,
      openingFloat: body.value.openingFloat,
    });
    if (!isOk(result)) {
      const e = result.error;
      switch (e.kind) {
        case 'StaffSessionNotValid':
          return reply.code(403).send({ error: 'staff_session_not_valid' });
        case 'BusinessUnitNotFound':
        case 'BusinessUnitInactive':
          return replyWithUnitError(reply, e);
        case 'InvalidOpeningFloat':
          // The request schema already refuses this; here for completeness.
          return reply.code(400).send({ error: e.kind, ...e });
        case 'TillRegisterNotFound':
          return reply.code(404).send({ error: 'till_register_not_found', ...e });
        case 'TillNotSetUp':
        case 'TillRegisterNotUsable':
        case 'TillShiftAlreadyOpen':
          return reply.code(409).send({ error: e.kind, ...e });
      }
    }
    const shift = result.value;
    const totals = await withTenantTx(ctx.userDb, (tx) => computeTillShiftTotals(tx, shift));
    return reply.code(201).send(serializeShiftWithTotals(shift, totals));
  });

  app.get(`${REGISTER_SHIFTS}/current`, { preHandler }, async (request, reply) => {
    const path = parseTillRegisterIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadRegisterId(reply, path);
    const unit = guardedBusinessUnit(request);

    const found = await withTenantTx(ctx.userDb, async (tx) => {
      const register = await findTillRegisterById(tx, unit.id, path.id);
      if (register === null) return 'no_register' as const;
      const shift = await findOpenTillShift(tx, register.id);
      if (shift === null) return 'no_shift' as const;
      return { shift, totals: await computeTillShiftTotals(tx, shift) };
    });
    if (found === 'no_register') {
      return reply.code(404).send({ error: 'till_register_not_found' });
    }
    if (found === 'no_shift') {
      return reply.code(404).send({ error: 'no_open_shift' });
    }
    return reply.code(200).send(serializeShiftWithTotals(found.shift, found.totals));
  });

  app.post(`${SHIFTS}/:id/close`, { preHandler }, async (request, reply) => {
    const token = readStaffSessionToken(request);
    if (token === null) {
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    }
    const path = parseShiftIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadShiftId(reply, path);
    const body = parseCloseShiftBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);

    const result = await closeTillShift(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      staffSessionToken: token,
      shiftId: path.id,
      ...body.value,
    });
    if (!isOk(result)) {
      const e = result.error;
      switch (e.kind) {
        case 'StaffSessionNotValid':
          return reply.code(403).send({ error: 'staff_session_not_valid' });
        case 'InvalidCountedCash':
        case 'InvalidClosingNote':
          // The request schema already refuses these; here for completeness.
          return reply.code(400).send({ error: e.kind, ...e });
        case 'TillShiftNotFound':
          return reply.code(404).send({ error: 'till_shift_not_found', ...e });
        case 'TillShiftAlreadyClosed':
          return reply.code(409).send({
            error: e.kind,
            kind: e.kind,
            shiftId: e.shiftId,
            closedAt: e.closedAt.toISOString(),
          });
        case 'NoteRequiredForDifference':
          return reply.code(409).send({
            error: e.kind,
            kind: e.kind,
            shiftId: e.shiftId,
            currency: e.expectedCash.currency,
            expectedCash: cash(e.expectedCash, 'expectedCash'),
            countedCash: cash(e.countedCash, 'countedCash'),
          });
      }
    }
    return reply.code(200).send(serializeShiftWithTotals(result.value.shift, result.value.totals));
  });

  app.get(SHIFTS, { preHandler }, async (request, reply) => {
    const parsed = parseListShiftsQuery(request.query);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidQuery':
          return reply.code(400).send({ error: 'invalid_query', issues: e.issues });
        case 'InvalidTillRegisterId':
          return reply.code(400).send({ error: 'invalid_till_register_id', details: e.details });
        case 'InvalidCursor':
          return reply.code(400).send({ error: 'invalid_cursor', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(ctx.userDb, (tx) =>
      listTillShifts(tx, unit.id, filters, cursor, limit),
    );
    return reply.code(200).send({
      shifts: page.shifts.map(serializeShift),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get(`${SHIFTS}/:id`, { preHandler }, async (request, reply) => {
    const path = parseShiftIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadShiftId(reply, path);
    const unit = guardedBusinessUnit(request);

    const found = await withTenantTx(ctx.userDb, async (tx) => {
      const shift = await findTillShiftById(tx, unit.id, path.id);
      if (shift === null) return null;
      return { shift, totals: await computeTillShiftTotals(tx, shift) };
    });
    if (found === null) {
      return reply.code(404).send({ error: 'till_shift_not_found' });
    }
    return reply.code(200).send(serializeShiftWithTotals(found.shift, found.totals));
  });
}

function replyWithBadRegisterId(
  reply: FastifyReply,
  path: Exclude<ReturnType<typeof parseTillRegisterIdPathParam>, { kind: 'ok' }>,
): FastifyReply {
  if (path.kind === 'invalid_path_param') {
    return reply.code(400).send({ error: 'invalid_path_param' });
  }
  return reply.code(400).send({ error: 'invalid_till_register_id', details: path.details });
}

function replyWithBadShiftId(
  reply: FastifyReply,
  path: Exclude<ReturnType<typeof parseShiftIdPathParam>, { kind: 'ok' }>,
): FastifyReply {
  if (path.kind === 'invalid_path_param') {
    return reply.code(400).send({ error: 'invalid_path_param' });
  }
  return reply.code(400).send({ error: 'invalid_till_shift_id', details: path.details });
}

const cash = (m: Money, field: string): number => bigintToSafeNumber(m.amount, field);

/** A shift without its totals, as the listing returns it. */
function serializeShift(shift: TillShift): Record<string, unknown> {
  const closing = shift.closing;
  return {
    id: shift.id,
    tenantId: shift.tenantId,
    businessUnitId: shift.businessUnitId,
    tillRegisterId: shift.tillRegisterId,
    status: shift.status,
    currency: shift.openingFloat.currency,
    openedAt: shift.openedAt.toISOString(),
    openedBy: shift.openedBy,
    openingFloat: cash(shift.openingFloat, 'openingFloat'),
    // Null while the shift is open.
    closing:
      closing === null
        ? null
        : {
            at: closing.at.toISOString(),
            by: closing.by,
            expectedCash: cash(closing.expectedCash, 'closing.expectedCash'),
            countedCash: cash(closing.countedCash, 'closing.countedCash'),
            // Counted minus expected: negative when cash is missing.
            difference: cash(closing.difference, 'closing.difference'),
            note: closing.note,
          },
    createdAt: shift.createdAt.toISOString(),
  };
}

function serializeShiftWithTotals(
  shift: TillShift,
  totals: TillShiftTotals,
): Record<string, unknown> {
  return {
    ...serializeShift(shift),
    totals: {
      saleCount: totals.saleCount,
      cancellationCount: totals.cancellationCount,
      total: cash(totals.total, 'totals.total'),
      totalNet: cash(totals.totalNet, 'totals.totalNet'),
      totalVat: cash(totals.totalVat, 'totals.totalVat'),
      totalConsumptionTax: cash(totals.totalConsumptionTax, 'totals.totalConsumptionTax'),
      byPaymentMethod: totals.byPaymentMethod.map((p) => ({
        paymentMethod: p.paymentMethod,
        total: cash(p.total, 'totals.byPaymentMethod.total'),
      })),
      taxes: totals.taxes.map((t) => ({
        vatRateBp: t.vatRateBp,
        consumptionTaxRateBp: t.consumptionTaxRateBp,
        gross: cash(t.gross, 'totals.taxes.gross'),
        net: cash(t.net, 'totals.taxes.net'),
        vat: cash(t.vat, 'totals.taxes.vat'),
        consumptionTax: cash(t.consumptionTax, 'totals.taxes.consumptionTax'),
      })),
      byStaffMember: totals.byStaffMember.map((s) => ({
        staffMemberId: s.staffMemberId,
        name: s.name,
        saleCount: s.saleCount,
        cancellationCount: s.cancellationCount,
        total: cash(s.total, 'totals.byStaffMember.total'),
      })),
      // Cash moved without a sale, per kind; a reversed movement is not counted.
      cashMovements: totals.cashMovements.map((movement) => ({
        kind: movement.kind,
        count: movement.count,
        total: cash(movement.total, 'totals.cashMovements.total'),
      })),
      // What the drawer should hold now: the float, plus cash sales,
      // plus cash brought in, minus cash taken out and paid out.
      expectedCash: cash(totals.expectedCash, 'totals.expectedCash'),
    },
  };
}
