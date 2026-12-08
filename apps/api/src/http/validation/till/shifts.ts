import {
  type InvalidIdError,
  type Result,
  type TillShiftId,
  err,
  isOk,
  ok,
  parseTillRegisterId,
  parseTillShiftId,
} from '@bi/core';
import {
  DEFAULT_SHIFT_LIST_LIMIT,
  MAX_SHIFT_LIST_LIMIT,
  TILL_SHIFT_CASH_MAX,
  TILL_SHIFT_NOTE_MAX_LENGTH,
  TILL_SHIFT_STATUSES,
  type TillShiftCursor,
  type TillShiftListFilters,
} from '@bi/till';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../../cursors.js';

/**
 * Request validation for the till's shift routes, in the usual two
 * stages: Zod for shape, then the domain parsers for ids.
 *
 * Cash travels as integer minor units of the register's currency, with
 * no currency beside it: the currency is the register's, not the
 * client's to choose.
 */
const cashSchema = z.number().int().min(0).max(Number(TILL_SHIFT_CASH_MAX));

// -----------------------------------------------------------------------------
// Bodies
// -----------------------------------------------------------------------------

const openBodySchema = z.object({ openingFloat: cashSchema }).strict();

export function parseOpenShiftBody(
  raw: unknown,
): Result<{ openingFloat: bigint }, { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }> {
  const shape = openBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  return ok({ openingFloat: BigInt(shape.data.openingFloat) });
}

/** The note is trimmed here. An empty one is refused: leave it out instead. */
const closeBodySchema = z
  .object({
    countedCash: cashSchema,
    note: z.string().trim().min(1).max(TILL_SHIFT_NOTE_MAX_LENGTH).optional(),
  })
  .strict();

export type ParsedCloseShiftBody = { countedCash: bigint; note?: string };

export function parseCloseShiftBody(
  raw: unknown,
): Result<ParsedCloseShiftBody, { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }> {
  const shape = closeBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body: ParsedCloseShiftBody = { countedCash: BigInt(shape.data.countedCash) };
  if (shape.data.note !== undefined) body.note = shape.data.note;
  return ok(body);
}

// -----------------------------------------------------------------------------
// Path param
// -----------------------------------------------------------------------------

export type ParsedShiftIdParam =
  | { kind: 'ok'; id: TillShiftId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_till_shift_id'; details: InvalidIdError };

export function parseShiftIdPathParam(raw: unknown): ParsedShiftIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseTillShiftId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_till_shift_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}

// -----------------------------------------------------------------------------
// GET .../shifts query
// -----------------------------------------------------------------------------

const listQuerySchema = z.object({
  tillRegisterId: z.string().optional(),
  status: z.enum(TILL_SHIFT_STATUSES).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_SHIFT_LIST_LIMIT).optional(),
});

export type ListShiftsValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidTillRegisterId'; details: InvalidIdError }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListShiftsQuery = {
  filters: TillShiftListFilters;
  cursor: TillShiftCursor | null;
  limit: number;
};

function validateCursor(parsed: unknown): TillShiftCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  if (!('openedAt' in parsed) || typeof parsed.openedAt !== 'string') {
    throw new Error('cursor.openedAt: expected string');
  }
  if (Number.isNaN(new Date(parsed.openedAt).getTime())) {
    throw new Error('cursor.openedAt: not a timestamp');
  }
  if (!('id' in parsed) || typeof parsed.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parseTillShiftId(parsed.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { openedAt: new Date(parsed.openedAt).toISOString(), id: idResult.value };
}

export function parseListShiftsQuery(
  raw: unknown,
): Result<ParsedListShiftsQuery, ListShiftsValidationError> {
  const shape = listQuerySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  }
  const q = shape.data;

  const filters: TillShiftListFilters = {};
  if (q.tillRegisterId !== undefined) {
    const parsed = parseTillRegisterId(q.tillRegisterId);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidTillRegisterId', details: parsed.error });
    }
    filters.tillRegisterId = parsed.value;
  }
  if (q.status !== undefined) filters.status = q.status;

  let cursor: TillShiftCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validateCursor);
    if (!isOk(decoded)) {
      return err({ kind: 'InvalidCursor', details: decoded.error });
    }
    cursor = decoded.value;
  }

  return ok({ filters, cursor, limit: q.limit ?? DEFAULT_SHIFT_LIST_LIMIT });
}
