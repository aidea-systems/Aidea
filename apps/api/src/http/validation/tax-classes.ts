import {
  type BasisPoints,
  type InvalidBasisPointsError,
  type InvalidIdError,
  type LegalEntityId,
  type Result,
  type TaxClassId,
  err,
  isOk,
  ok,
  parseBasisPoints,
  parseLegalEntityId,
  parseTaxClassId,
} from '@bi/core';
import {
  type CreateTaxClassInput,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  TAX_CLASS_NAME_MAX_LENGTH,
  type TaxClassCursor,
  type TaxClassListFilters,
  type UpdatableTaxClassFields,
} from '@bi/financial';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../cursors.js';

/**
 * Request validation for /v1/tax-classes, in the usual two stages: Zod
 * for shape, then the domain parsers for ids and rates.
 *
 * Rates travel as whole numbers of basis points (`vatRateBp: 2500` is
 * 25%). Zod only requires an integer; whether it is a valid rate is
 * `parseBasisPoints`'s answer, mapped to its own 400 so a client can
 * tell "malformed body" from "a rate out of range".
 *
 * This is the boundary where a tax class name is trimmed. The services
 * and the database expect it already trimmed.
 */
const nameSchema = z.string().trim().min(1).max(TAX_CLASS_NAME_MAX_LENGTH);
const rateSchema = z.number().int();

// -----------------------------------------------------------------------------
// GET /v1/tax-classes query
// -----------------------------------------------------------------------------

const listTaxClassesQuerySchema = z.object({
  legalEntityId: z.string().optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export type ListTaxClassesValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListTaxClassesQuery = {
  filters: TaxClassListFilters;
  cursor: TaxClassCursor | null;
  limit: number;
};

function validateTaxClassCursor(parsed: unknown): TaxClassCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  if (!('name' in parsed) || typeof parsed.name !== 'string') {
    throw new Error('cursor.name: expected string');
  }
  if (!('id' in parsed) || typeof parsed.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parseTaxClassId(parsed.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { name: parsed.name, id: idResult.value };
}

export function parseListTaxClassesQuery(
  raw: unknown,
): Result<ParsedListTaxClassesQuery, ListTaxClassesValidationError> {
  const shape = listTaxClassesQuerySchema.safeParse(raw);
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

  let cursor: TaxClassCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validateTaxClassCursor);
    if (!isOk(decoded)) {
      return err({ kind: 'InvalidCursor', details: decoded.error });
    }
    cursor = decoded.value;
  }

  const filters: TaxClassListFilters = { includeInactive: q.includeInactive };
  if (legalEntityId !== undefined) filters.legalEntityId = legalEntityId;

  return ok({ filters, cursor, limit: q.limit ?? DEFAULT_LIST_LIMIT });
}

// -----------------------------------------------------------------------------
// Path param
// -----------------------------------------------------------------------------

export type ParsedTaxClassIdParam =
  | { kind: 'ok'; id: TaxClassId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_tax_class_id'; details: InvalidIdError };

export function parseTaxClassIdPathParam(raw: unknown): ParsedTaxClassIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseTaxClassId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_tax_class_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}

// -----------------------------------------------------------------------------
// POST /v1/tax-classes body
// -----------------------------------------------------------------------------

/**
 * `consumptionTaxRateBp` may be left out and then means 0: most classes
 * carry no consumption tax. `vatRateBp` is always required, so a class
 * is never created with a VAT rate nobody chose.
 */
const createTaxClassBodySchema = z
  .object({
    legalEntityId: z.string(),
    name: nameSchema,
    vatRateBp: rateSchema,
    consumptionTaxRateBp: rateSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type TaxRateValidationError =
  | { kind: 'InvalidVatRate'; details: InvalidBasisPointsError }
  | { kind: 'InvalidConsumptionTaxRate'; details: InvalidBasisPointsError };

export type CreateTaxClassValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | TaxRateValidationError;

export function parseCreateTaxClassBody(
  raw: unknown,
): Result<CreateTaxClassInput, CreateTaxClassValidationError> {
  const shape = createTaxClassBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;

  const legalEntityIdResult = parseLegalEntityId(body.legalEntityId);
  if (!isOk(legalEntityIdResult)) {
    return err({ kind: 'InvalidLegalEntityId', details: legalEntityIdResult.error });
  }
  const vatRate = parseBasisPoints(body.vatRateBp);
  if (!isOk(vatRate)) {
    return err({ kind: 'InvalidVatRate', details: vatRate.error });
  }
  const consumptionTaxRate = parseBasisPoints(body.consumptionTaxRateBp ?? 0);
  if (!isOk(consumptionTaxRate)) {
    return err({ kind: 'InvalidConsumptionTaxRate', details: consumptionTaxRate.error });
  }

  const input: CreateTaxClassInput = {
    legalEntityId: legalEntityIdResult.value,
    name: body.name,
    vatRateBp: vatRate.value,
    consumptionTaxRateBp: consumptionTaxRate.value,
  };
  if (body.metadata !== undefined) input.metadata = body.metadata;
  return ok(input);
}

// -----------------------------------------------------------------------------
// PATCH /v1/tax-classes/:id body
// -----------------------------------------------------------------------------

const updateTaxClassBodySchema = z
  .object({
    name: nameSchema.optional(),
    vatRateBp: rateSchema.optional(),
    consumptionTaxRateBp: rateSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type UpdateTaxClassValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | TaxRateValidationError;

export function parseUpdateTaxClassBody(
  raw: unknown,
): Result<Partial<UpdatableTaxClassFields>, UpdateTaxClassValidationError> {
  const shape = updateTaxClassBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;

  let vatRateBp: BasisPoints | undefined;
  if (body.vatRateBp !== undefined) {
    const parsed = parseBasisPoints(body.vatRateBp);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidVatRate', details: parsed.error });
    }
    vatRateBp = parsed.value;
  }
  let consumptionTaxRateBp: BasisPoints | undefined;
  if (body.consumptionTaxRateBp !== undefined) {
    const parsed = parseBasisPoints(body.consumptionTaxRateBp);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidConsumptionTaxRate', details: parsed.error });
    }
    consumptionTaxRateBp = parsed.value;
  }

  const fields: Partial<UpdatableTaxClassFields> = {};
  if (body.name !== undefined) fields.name = body.name;
  if (vatRateBp !== undefined) fields.vatRateBp = vatRateBp;
  if (consumptionTaxRateBp !== undefined) fields.consumptionTaxRateBp = consumptionTaxRateBp;
  if (body.metadata !== undefined) fields.metadata = body.metadata;
  return ok(fields);
}
