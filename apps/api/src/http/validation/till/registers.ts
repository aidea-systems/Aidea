import {
  type CashRegisterId,
  type InvalidIdError,
  type Result,
  type TillRegisterId,
  err,
  isOk,
  ok,
  parseCashRegisterId,
  parseTillRegisterId,
} from '@bi/core';
import { z } from 'zod';

/**
 * Request validation for the till's register routes, in the usual two
 * stages: Zod for shape, then the domain parsers for ids.
 */

// -----------------------------------------------------------------------------
// GET .../registers query
// -----------------------------------------------------------------------------

const listQuerySchema = z.object({
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

export function parseListTillRegistersQuery(
  raw: unknown,
): Result<{ includeInactive: boolean }, { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }> {
  const shape = listQuerySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  }
  return ok({ includeInactive: shape.data.includeInactive });
}

// -----------------------------------------------------------------------------
// Path params
// -----------------------------------------------------------------------------

export type ParsedTillRegisterIdParam =
  | { kind: 'ok'; id: TillRegisterId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_till_register_id'; details: InvalidIdError };

export function parseTillRegisterIdPathParam(raw: unknown): ParsedTillRegisterIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseTillRegisterId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_till_register_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}

/**
 * `:year` as a whole number. Whether it is a year a first number can be
 * set for is the service's rule (`InvalidNumberYear`); here it only has
 * to be digits.
 */
export function parseYearPathParam(raw: unknown): number | null {
  const shape = z.object({ year: z.string().regex(/^\d{1,6}$/u) }).safeParse(raw);
  return shape.success ? Number(shape.data.year) : null;
}

// -----------------------------------------------------------------------------
// Bodies
// -----------------------------------------------------------------------------

/**
 * `.strict()` rejects `businessUnitId` and `legalEntityId`: the unit is
 * the one in the path, and the legal entity is the unit's.
 */
const attachBodySchema = z
  .object({
    cashRegisterId: z.string(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type AttachTillRegisterBodyError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidCashRegisterId'; details: InvalidIdError };

export type ParsedAttachTillRegisterBody = {
  cashRegisterId: CashRegisterId;
  metadata?: Record<string, unknown>;
};

export function parseAttachTillRegisterBody(
  raw: unknown,
): Result<ParsedAttachTillRegisterBody, AttachTillRegisterBodyError> {
  const shape = attachBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const cashRegisterId = parseCashRegisterId(shape.data.cashRegisterId);
  if (!isOk(cashRegisterId)) {
    return err({ kind: 'InvalidCashRegisterId', details: cashRegisterId.error });
  }
  const body: ParsedAttachTillRegisterBody = { cashRegisterId: cashRegisterId.value };
  if (shape.data.metadata !== undefined) body.metadata = shape.data.metadata;
  return ok(body);
}

/**
 * The body of `PUT .../years/:year`. Any whole number passes here; the
 * allowed range is the service's rule (`InvalidFirstNumber`), so that
 * it is stated in one place.
 */
const firstNumberBodySchema = z.object({ firstNumber: z.number().int() }).strict();

export function parseFirstNumberBody(
  raw: unknown,
): Result<{ firstNumber: number }, { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }> {
  const shape = firstNumberBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  return ok(shape.data);
}
