import {
  type BusinessPremisesId,
  type CashRegisterId,
  type InvalidCashRegisterCodeError,
  type InvalidIdError,
  type LegalEntityId,
  type Result,
  err,
  isOk,
  ok,
  parseAccountId,
  parseBusinessPremisesId,
  parseCashRegisterCode,
  parseCashRegisterId,
  parseLegalEntityId,
} from '@bi/core';
import {
  CASH_REGISTER_NAME_MAX_LENGTH,
  type CashRegisterCursor,
  type CashRegisterListFilters,
  type CreateCashRegisterInput,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  type UpdatableCashRegisterFields,
} from '@bi/financial';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../cursors.js';

/**
 * Request validation for /v1/cash-registers, in the usual two stages:
 * Zod for shape, then the domain parsers for ids and the register code.
 *
 * The name is trimmed here; the services and the database expect it
 * already trimmed.
 */
const nameSchema = z.string().trim().min(1).max(CASH_REGISTER_NAME_MAX_LENGTH);
const currencyEnum = z.enum(['EUR', 'USD', 'HRK', 'GBP', 'CHF']);

// -----------------------------------------------------------------------------
// GET /v1/cash-registers query
// -----------------------------------------------------------------------------

const listQuerySchema = z.object({
  legalEntityId: z.string().optional(),
  businessPremisesId: z.string().optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export type ListCashRegistersValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidBusinessPremisesId'; details: InvalidIdError }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListCashRegistersQuery = {
  filters: CashRegisterListFilters;
  cursor: CashRegisterCursor | null;
  limit: number;
};

function validateCursor(parsed: unknown): CashRegisterCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  if (!('name' in parsed) || typeof parsed.name !== 'string') {
    throw new Error('cursor.name: expected string');
  }
  if (!('id' in parsed) || typeof parsed.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parseCashRegisterId(parsed.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { name: parsed.name, id: idResult.value };
}

export function parseListCashRegistersQuery(
  raw: unknown,
): Result<ParsedListCashRegistersQuery, ListCashRegistersValidationError> {
  const shape = listQuerySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  }
  const q = shape.data;

  let legalEntityId: LegalEntityId | undefined;
  if (q.legalEntityId !== undefined) {
    const parsed = parseLegalEntityId(q.legalEntityId);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidLegalEntityId', details: parsed.error });
    }
    legalEntityId = parsed.value;
  }

  let businessPremisesId: BusinessPremisesId | undefined;
  if (q.businessPremisesId !== undefined) {
    const parsed = parseBusinessPremisesId(q.businessPremisesId);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidBusinessPremisesId', details: parsed.error });
    }
    businessPremisesId = parsed.value;
  }

  let cursor: CashRegisterCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validateCursor);
    if (!isOk(decoded)) {
      return err({ kind: 'InvalidCursor', details: decoded.error });
    }
    cursor = decoded.value;
  }

  const filters: CashRegisterListFilters = { includeInactive: q.includeInactive };
  if (legalEntityId !== undefined) filters.legalEntityId = legalEntityId;
  if (businessPremisesId !== undefined) filters.businessPremisesId = businessPremisesId;

  return ok({ filters, cursor, limit: q.limit ?? DEFAULT_LIST_LIMIT });
}

// -----------------------------------------------------------------------------
// Path param
// -----------------------------------------------------------------------------

export type ParsedCashRegisterIdParam =
  | { kind: 'ok'; id: CashRegisterId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_cash_register_id'; details: InvalidIdError };

export function parseCashRegisterIdPathParam(raw: unknown): ParsedCashRegisterIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseCashRegisterId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_cash_register_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}

// -----------------------------------------------------------------------------
// POST /v1/cash-registers body
// -----------------------------------------------------------------------------

/**
 * There is no `legalEntityId`: it is taken from the premises. `code` is
 * a string of digits ("1"), not a JSON number, because it can be up to
 * 20 digits long.
 */
const createBodySchema = z
  .object({
    businessPremisesId: z.string(),
    code: z.string(),
    name: nameSchema,
    currency: currencyEnum,
    linkedAccountId: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type CreateCashRegisterValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidBusinessPremisesId'; details: InvalidIdError }
  | { kind: 'InvalidCode'; details: InvalidCashRegisterCodeError }
  | { kind: 'InvalidLinkedAccountId'; details: InvalidIdError };

export function parseCreateCashRegisterBody(
  raw: unknown,
): Result<CreateCashRegisterInput, CreateCashRegisterValidationError> {
  const shape = createBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;

  const premisesIdResult = parseBusinessPremisesId(body.businessPremisesId);
  if (!isOk(premisesIdResult)) {
    return err({ kind: 'InvalidBusinessPremisesId', details: premisesIdResult.error });
  }
  const codeResult = parseCashRegisterCode(body.code);
  if (!isOk(codeResult)) {
    return err({ kind: 'InvalidCode', details: codeResult.error });
  }

  const input: CreateCashRegisterInput = {
    businessPremisesId: premisesIdResult.value,
    code: codeResult.value,
    name: body.name,
    currency: body.currency,
  };
  if (body.linkedAccountId !== undefined) {
    const accountIdResult = parseAccountId(body.linkedAccountId);
    if (!isOk(accountIdResult)) {
      return err({ kind: 'InvalidLinkedAccountId', details: accountIdResult.error });
    }
    input.linkedAccountId = accountIdResult.value;
  }
  if (body.metadata !== undefined) input.metadata = body.metadata;
  return ok(input);
}

// -----------------------------------------------------------------------------
// PATCH /v1/cash-registers/:id body
// -----------------------------------------------------------------------------

/**
 * `linkedAccountId: null` unlinks; leaving the key out keeps the link.
 * `.strict()` rejects `code`, `businessPremisesId` and `currency`: all
 * create-only.
 */
const updateBodySchema = z
  .object({
    name: nameSchema.optional(),
    linkedAccountId: z.union([z.string(), z.null()]).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type UpdateCashRegisterValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLinkedAccountId'; details: InvalidIdError };

export function parseUpdateCashRegisterBody(
  raw: unknown,
): Result<Partial<UpdatableCashRegisterFields>, UpdateCashRegisterValidationError> {
  const shape = updateBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;

  const fields: Partial<UpdatableCashRegisterFields> = {};
  if (body.name !== undefined) fields.name = body.name;
  if (body.linkedAccountId === null) {
    fields.linkedAccountId = null;
  } else if (body.linkedAccountId !== undefined) {
    const accountIdResult = parseAccountId(body.linkedAccountId);
    if (!isOk(accountIdResult)) {
      return err({ kind: 'InvalidLinkedAccountId', details: accountIdResult.error });
    }
    fields.linkedAccountId = accountIdResult.value;
  }
  if (body.metadata !== undefined) fields.metadata = body.metadata;
  return ok(fields);
}
