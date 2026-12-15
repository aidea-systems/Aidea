import { isOk } from '@bi/core';
import { withTenantTx } from '@bi/db';
import {
  type CashMovement,
  type RecordedCashMovement,
  listCashMovements,
  recordCashMovement,
  reverseCashMovement,
} from '@bi/till';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { encodeCursor } from '../../cursors.js';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { readStaffSessionToken } from '../../lib/staff-session-header.js';
import { bigintToSafeNumber } from '../../serialize/bigint.js';
import {
  type CashMovementBodyError,
  parseCashMovementIdPathParam,
  parseListCashMovementsQuery,
  parseRecordCashMovementBody,
  parseReverseCashMovementBody,
} from '../../validation/till/cash-movements.js';
import { parseTillRegisterIdPathParam } from '../../validation/till/registers.js';
import { TILL_BASE_PATH, type TillRouteContext, replyWithUnitError } from './context.js';

/**
 * Cash put into or taken out of a register's drawer during a shift,
 * without a sale (docs/modules/till.md, "CashMovement"):
 *
 *   POST .../till/registers/:id/cash-movements    record one
 *   POST .../till/cash-movements/:id/reverse      take one back
 *   GET  .../till/cash-movements                  newest first; shiftId,
 *                                                 tillRegisterId, kind
 *
 * A movement is `{ kind, amount, description, clientRequestId }`:
 *
 *   - `to_safe`: taken out of the drawer to the safe or the bank. Also
 *     what the owner taking cash for himself is.
 *   - `from_safe`: brought into the drawer from the safe, such as change.
 *   - `paid_out`: paid out of the drawer for something. `description`
 *     is required. **It shows in the owner's overview as an expense of
 *     the venue**, which cash to the safe does not.
 *
 * `amount` is integer minor units of the register's currency, greater
 * than zero. Who does it comes from the header `x-staff-session`. A new
 * record answers 201; a repeat of the same `clientRequestId` answers
 * 200 with the same record and `"repeated": true`.
 *
 * A movement is never edited. A wrong one is reversed, with a `reason`:
 * the answer is a second record of the same kind with a negative
 * `amount`. Only while the movement's shift is open.
 *
 * Cash may be paid to another business only up to 700 EUR per receipt
 * (Zakon o fiskalizaciji, čl. 30). This is not checked: the till does
 * not know who is paid.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body, query, id or cursor; a payout without a
 *         description
 *   403 - `staff_session_not_valid`. Never 401.
 *   404 - no such register or movement in this unit
 *   409 - the register has no open shift or cannot take cash; the
 *         till's settings name no account for this kind; the movement
 *         is already reversed, is itself a reversal, or its shift is
 *         closed; the client request id was used for another movement;
 *         the accounting period is closed, or the ledger refused
 */
const RECORD = `${TILL_BASE_PATH}/registers/:id/cash-movements`;
const MOVEMENTS = `${TILL_BASE_PATH}/cash-movements`;

export function registerCashMovementRoutes(app: FastifyInstance, ctx: TillRouteContext): void {
  const preHandler = ctx.guard;

  app.post(RECORD, { preHandler }, async (request, reply) => {
    const token = readStaffSessionToken(request);
    if (token === null) {
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    }
    const path = parseTillRegisterIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_till_register_id') {
      return reply.code(400).send({ error: 'invalid_till_register_id', details: path.details });
    }
    const body = parseRecordCashMovementBody(request.body);
    if (!isOk(body)) return replyWithBodyError(reply, body.error);
    const unit = guardedBusinessUnit(request);

    const result = await recordCashMovement(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      staffSessionToken: token,
      tillRegisterId: path.id,
      ...body.value,
    });
    if (!isOk(result)) {
      const e = result.error;
      switch (e.kind) {
        case 'StaffSessionNotValid':
          return reply.code(403).send({ error: 'staff_session_not_valid' });
        case 'BusinessUnitNotFound':
        case 'BusinessUnitInactive':
          return replyWithUnitError(reply, e);
        case 'InvalidCashMovementAmount':
        case 'InvalidCashMovementDescription':
          // The request schema already refuses these; here for completeness.
          return reply.code(400).send({ error: e.kind, ...e });
        case 'CashMovementDescriptionRequired':
          return reply.code(400).send({ error: 'description_required', ...e });
        case 'TillRegisterNotFound':
          return reply.code(404).send({ error: 'till_register_not_found', ...e });
        case 'TillNotSetUp':
        case 'CashMovementAccountNotSet':
        case 'TillRegisterNotUsable':
        case 'NoOpenShift':
        case 'ClientRequestIdAlreadyUsed':
          return reply.code(409).send({ error: e.kind, ...e });
        case 'AccountingPeriodClosed':
          return replyWithPeriodClosed(reply, e);
        case 'LedgerRefused':
          return reply.code(409).send({ error: e.kind, kind: e.kind, reason: e.error.kind });
      }
    }
    return replyWithRecorded(reply, result.value);
  });

  app.post(`${MOVEMENTS}/:id/reverse`, { preHandler }, async (request, reply) => {
    const token = readStaffSessionToken(request);
    if (token === null) {
      return reply.code(403).send({ error: 'staff_session_not_valid' });
    }
    const path = parseCashMovementIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_cash_movement_id') {
      return reply.code(400).send({ error: 'invalid_cash_movement_id', details: path.details });
    }
    const body = parseReverseCashMovementBody(request.body);
    if (!isOk(body)) return replyWithBodyError(reply, body.error);
    const unit = guardedBusinessUnit(request);

    const result = await reverseCashMovement(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      staffSessionToken: token,
      movementId: path.id,
      ...body.value,
    });
    if (!isOk(result)) {
      const e = result.error;
      switch (e.kind) {
        case 'StaffSessionNotValid':
          return reply.code(403).send({ error: 'staff_session_not_valid' });
        case 'BusinessUnitNotFound':
        case 'BusinessUnitInactive':
          return replyWithUnitError(reply, e);
        // The person at the till does not hold take-back-cash (ADR 0026, decision 16).
        // Not 401 and not the role check's not_permitted: the sign-in is fine.
        case 'StaffNotPermitted':
          return reply.code(403).send({ error: 'staff_not_permitted', ...e });
        case 'InvalidReversalReason':
          // The request schema already refuses this; here for completeness.
          return reply.code(400).send({ error: e.kind, ...e });
        case 'CashMovementNotFound':
          return reply.code(404).send({ error: 'cash_movement_not_found', ...e });
        case 'CannotReverseAReversal':
        case 'CashMovementAlreadyReversed':
        case 'CashMovementShiftClosed':
        case 'ClientRequestIdAlreadyUsed':
          return reply.code(409).send({ error: e.kind, ...e });
        case 'AccountingPeriodClosed':
          return replyWithPeriodClosed(reply, e);
        case 'LedgerRefused':
          return reply.code(409).send({ error: e.kind, kind: e.kind, reason: e.error.kind });
      }
    }
    return replyWithRecorded(reply, result.value);
  });

  app.get(MOVEMENTS, { preHandler }, async (request, reply) => {
    const parsed = parseListCashMovementsQuery(request.query);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidQuery':
          return reply.code(400).send({ error: 'invalid_query', issues: e.issues });
        case 'InvalidTillShiftId':
          return reply.code(400).send({ error: 'invalid_till_shift_id', details: e.details });
        case 'InvalidTillRegisterId':
          return reply.code(400).send({ error: 'invalid_till_register_id', details: e.details });
        case 'InvalidCursor':
          return reply.code(400).send({ error: 'invalid_cursor', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(ctx.userDb, (tx) =>
      listCashMovements(tx, unit.id, filters, cursor, limit),
    );
    return reply.code(200).send({
      cashMovements: page.cashMovements.map(serializeCashMovement),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });
}

function replyWithBodyError(reply: FastifyReply, e: CashMovementBodyError): FastifyReply {
  switch (e.kind) {
    case 'InvalidBody':
      return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
    case 'InvalidClientRequestId':
      return reply.code(400).send({ error: 'invalid_client_request_id' });
  }
}

function replyWithPeriodClosed(
  reply: FastifyReply,
  e: { kind: 'AccountingPeriodClosed'; businessDate: Date; periodId: string },
): FastifyReply {
  return reply.code(409).send({
    error: e.kind,
    kind: e.kind,
    businessDate: e.businessDate.toISOString().slice(0, 10),
    periodId: e.periodId,
  });
}

function replyWithRecorded(reply: FastifyReply, recorded: RecordedCashMovement): FastifyReply {
  return reply
    .code(recorded.repeated ? 200 : 201)
    .send({ ...serializeCashMovement(recorded.movement), repeated: recorded.repeated });
}

function serializeCashMovement(movement: CashMovement): Record<string, unknown> {
  return {
    id: movement.id,
    tenantId: movement.tenantId,
    businessUnitId: movement.businessUnitId,
    legalEntityId: movement.legalEntityId,
    tillRegisterId: movement.tillRegisterId,
    shiftId: movement.shiftId,
    kind: movement.kind,
    currency: movement.amount.currency,
    // Positive on a movement, negative on the record that reverses one.
    amount: bigintToSafeNumber(movement.amount.amount, 'amount'),
    description: movement.description,
    occurredAt: movement.occurredAt.toISOString(),
    by: movement.by,
    clientRequestId: movement.clientRequestId,
    transactionId: movement.transactionId,
    reversesMovementId: movement.reversesMovementId,
    reversalReason: movement.reversalReason,
    reversedByMovementId: movement.reversedByMovementId,
    createdAt: movement.createdAt.toISOString(),
  };
}
