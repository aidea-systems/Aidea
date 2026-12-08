import {
  type InvalidIdError,
  type Result,
  type TillCashMovementId,
  err,
  isOk,
  isValidUuid,
  ok,
  parseTillCashMovementId,
  parseTillRegisterId,
  parseTillShiftId,
} from '@bi/core';
import {
  CASH_MOVEMENT_KINDS,
  CASH_MOVEMENT_TEXT_MAX_LENGTH,
  type CashMovementCursor,
  type CashMovementKind,
  type CashMovementListFilters,
  DEFAULT_CASH_MOVEMENT_LIST_LIMIT,
  MAX_CASH_MOVEMENT_LIST_LIMIT,
  TILL_SHIFT_CASH_MAX,
} from '@bi/till';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../../cursors.js';

/**
 * Request validation for the till's cash movement routes, in the usual
 * two stages: Zod for shape, then the domain parsers for ids.
 *
 * An amount is integer minor units of the register's currency, greater
 * than zero, with no currency and no sign: which way the cash goes is
 * the `kind`.
 */
const text = z.string().trim().min(1).max(CASH_MOVEMENT_TEXT_MAX_LENGTH);

// -----------------------------------------------------------------------------
// Bodies
// -----------------------------------------------------------------------------

/**
 * `description` is required for `paid_out`; that rule is the service's
 * (`CashMovementDescriptionRequired`), so that it is stated in one
 * place.
 */
const recordBodySchema = z
  .object({
    kind: z.enum(CASH_MOVEMENT_KINDS),
    amount: z.number().int().min(1).max(Number(TILL_SHIFT_CASH_MAX)),
    description: text.optional(),
    clientRequestId: z.string(),
  })
  .strict();

export type CashMovementBodyError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidClientRequestId' };

export type ParsedRecordCashMovementBody = {
  kind: CashMovementKind;
  amount: bigint;
  description?: string;
  clientRequestId: string;
};

export function parseRecordCashMovementBody(
  raw: unknown,
): Result<ParsedRecordCashMovementBody, CashMovementBodyError> {
  const shape = recordBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  if (!isValidUuid(shape.data.clientRequestId)) {
    return err({ kind: 'InvalidClientRequestId' });
  }
  const body: ParsedRecordCashMovementBody = {
    kind: shape.data.kind,
    amount: BigInt(shape.data.amount),
    clientRequestId: shape.data.clientRequestId,
  };
  if (shape.data.description !== undefined) body.description = shape.data.description;
  return ok(body);
}

const reverseBodySchema = z.object({ reason: text, clientRequestId: z.string() }).strict();

export function parseReverseCashMovementBody(
  raw: unknown,
): Result<{ reason: string; clientRequestId: string }, CashMovementBodyError> {
  const shape = reverseBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  if (!isValidUuid(shape.data.clientRequestId)) {
    return err({ kind: 'InvalidClientRequestId' });
  }
  return ok(shape.data);
}

// -----------------------------------------------------------------------------
// Path param
// -----------------------------------------------------------------------------

export type ParsedCashMovementIdParam =
  | { kind: 'ok'; id: TillCashMovementId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_cash_movement_id'; details: InvalidIdError };

export function parseCashMovementIdPathParam(raw: unknown): ParsedCashMovementIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseTillCashMovementId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_cash_movement_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}

// -----------------------------------------------------------------------------
// GET .../cash-movements query
// -----------------------------------------------------------------------------

const listQuerySchema = z.object({
  shiftId: z.string().optional(),
  tillRegisterId: z.string().optional(),
  kind: z.enum(CASH_MOVEMENT_KINDS).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_CASH_MOVEMENT_LIST_LIMIT).optional(),
});

export type ListCashMovementsValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidTillShiftId'; details: InvalidIdError }
  | { kind: 'InvalidTillRegisterId'; details: InvalidIdError }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListCashMovementsQuery = {
  filters: CashMovementListFilters;
  cursor: CashMovementCursor | null;
  limit: number;
};

function validateCursor(parsed: unknown): CashMovementCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  if (!('occurredAt' in parsed) || typeof parsed.occurredAt !== 'string') {
    throw new Error('cursor.occurredAt: expected string');
  }
  if (Number.isNaN(new Date(parsed.occurredAt).getTime())) {
    throw new Error('cursor.occurredAt: not a timestamp');
  }
  if (!('id' in parsed) || typeof parsed.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parseTillCashMovementId(parsed.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { occurredAt: new Date(parsed.occurredAt).toISOString(), id: idResult.value };
}

export function parseListCashMovementsQuery(
  raw: unknown,
): Result<ParsedListCashMovementsQuery, ListCashMovementsValidationError> {
  const shape = listQuerySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  }
  const q = shape.data;

  const filters: CashMovementListFilters = {};
  if (q.shiftId !== undefined) {
    const parsed = parseTillShiftId(q.shiftId);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidTillShiftId', details: parsed.error });
    }
    filters.shiftId = parsed.value;
  }
  if (q.tillRegisterId !== undefined) {
    const parsed = parseTillRegisterId(q.tillRegisterId);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidTillRegisterId', details: parsed.error });
    }
    filters.tillRegisterId = parsed.value;
  }
  if (q.kind !== undefined) filters.kind = q.kind;

  let cursor: CashMovementCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validateCursor);
    if (!isOk(decoded)) {
      return err({ kind: 'InvalidCursor', details: decoded.error });
    }
    cursor = decoded.value;
  }

  return ok({ filters, cursor, limit: q.limit ?? DEFAULT_CASH_MOVEMENT_LIST_LIMIT });
}
