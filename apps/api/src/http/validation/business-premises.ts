import {
  type BusinessPremisesId,
  type InvalidBusinessPremisesCodeError,
  type InvalidIdError,
  type LegalEntityId,
  type Result,
  err,
  isOk,
  ok,
  parseBusinessPremisesCode,
  parseBusinessPremisesId,
  parseLegalEntityId,
} from '@bi/core';
import {
  ADDRESS_CITY_MAX_LENGTH,
  ADDRESS_POSTAL_CODE_MAX_LENGTH,
  ADDRESS_STREET_MAX_LENGTH,
  BUSINESS_PREMISES_NAME_MAX_LENGTH,
  type BusinessPremisesCursor,
  type BusinessPremisesListFilters,
  type CreateBusinessPremisesInput,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  type UpdatableBusinessPremisesFields,
} from '@bi/financial';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../cursors.js';

/**
 * Request validation for /v1/business-premises, in the usual two
 * stages: Zod for shape, then the domain parsers for ids and the
 * premises code.
 *
 * This is the boundary where the name and the address parts are
 * trimmed and length-checked. The services and the database expect
 * them already trimmed.
 */
const nameSchema = z.string().trim().min(1).max(BUSINESS_PREMISES_NAME_MAX_LENGTH);

/** Always sent whole: an address is replaced, never patched part by part. */
const addressSchema = z
  .object({
    street: z.string().trim().min(1).max(ADDRESS_STREET_MAX_LENGTH),
    postalCode: z.string().trim().min(1).max(ADDRESS_POSTAL_CODE_MAX_LENGTH),
    city: z.string().trim().min(1).max(ADDRESS_CITY_MAX_LENGTH),
    country: z.string().regex(/^[A-Z]{2}$/u, 'country must be two upper-case letters'),
  })
  .strict();

// -----------------------------------------------------------------------------
// GET /v1/business-premises query
// -----------------------------------------------------------------------------

const listQuerySchema = z.object({
  legalEntityId: z.string().optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export type ListBusinessPremisesValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListBusinessPremisesQuery = {
  filters: BusinessPremisesListFilters;
  cursor: BusinessPremisesCursor | null;
  limit: number;
};

function validateCursor(parsed: unknown): BusinessPremisesCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  if (!('name' in parsed) || typeof parsed.name !== 'string') {
    throw new Error('cursor.name: expected string');
  }
  if (!('id' in parsed) || typeof parsed.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parseBusinessPremisesId(parsed.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { name: parsed.name, id: idResult.value };
}

export function parseListBusinessPremisesQuery(
  raw: unknown,
): Result<ParsedListBusinessPremisesQuery, ListBusinessPremisesValidationError> {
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

  let cursor: BusinessPremisesCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validateCursor);
    if (!isOk(decoded)) {
      return err({ kind: 'InvalidCursor', details: decoded.error });
    }
    cursor = decoded.value;
  }

  const filters: BusinessPremisesListFilters = { includeInactive: q.includeInactive };
  if (legalEntityId !== undefined) filters.legalEntityId = legalEntityId;

  return ok({ filters, cursor, limit: q.limit ?? DEFAULT_LIST_LIMIT });
}

// -----------------------------------------------------------------------------
// Path param
// -----------------------------------------------------------------------------

export type ParsedBusinessPremisesIdParam =
  | { kind: 'ok'; id: BusinessPremisesId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_business_premises_id'; details: InvalidIdError };

export function parseBusinessPremisesIdPathParam(raw: unknown): ParsedBusinessPremisesIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseBusinessPremisesId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_business_premises_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}

// -----------------------------------------------------------------------------
// POST /v1/business-premises body
// -----------------------------------------------------------------------------

const createBodySchema = z
  .object({
    legalEntityId: z.string(),
    code: z.string(),
    name: nameSchema,
    address: addressSchema,
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type CreateBusinessPremisesValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidCode'; details: InvalidBusinessPremisesCodeError };

export function parseCreateBusinessPremisesBody(
  raw: unknown,
): Result<CreateBusinessPremisesInput, CreateBusinessPremisesValidationError> {
  const shape = createBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;

  const legalEntityIdResult = parseLegalEntityId(body.legalEntityId);
  if (!isOk(legalEntityIdResult)) {
    return err({ kind: 'InvalidLegalEntityId', details: legalEntityIdResult.error });
  }
  const codeResult = parseBusinessPremisesCode(body.code);
  if (!isOk(codeResult)) {
    return err({ kind: 'InvalidCode', details: codeResult.error });
  }

  const input: CreateBusinessPremisesInput = {
    legalEntityId: legalEntityIdResult.value,
    code: codeResult.value,
    name: body.name,
    address: body.address,
  };
  if (body.metadata !== undefined) input.metadata = body.metadata;
  return ok(input);
}

// -----------------------------------------------------------------------------
// PATCH /v1/business-premises/:id body
// -----------------------------------------------------------------------------

/** `.strict()` rejects `code` and `legalEntityId`: both are create-only. */
const updateBodySchema = z
  .object({
    name: nameSchema.optional(),
    address: addressSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type UpdateBusinessPremisesValidationError = {
  kind: 'InvalidBody';
  issues: z.core.$ZodIssue[];
};

export function parseUpdateBusinessPremisesBody(
  raw: unknown,
): Result<Partial<UpdatableBusinessPremisesFields>, UpdateBusinessPremisesValidationError> {
  const shape = updateBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const fields: Partial<UpdatableBusinessPremisesFields> = {};
  if (shape.data.name !== undefined) fields.name = shape.data.name;
  if (shape.data.address !== undefined) fields.address = shape.data.address;
  if (shape.data.metadata !== undefined) fields.metadata = shape.data.metadata;
  return ok(fields);
}
