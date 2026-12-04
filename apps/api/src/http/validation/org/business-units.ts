import {
  type BusinessUnitId,
  type InvalidIdError,
  type LegalEntityId,
  type Result,
  err,
  isOk,
  ok,
  parseBusinessUnitId,
  parseLegalEntityId,
} from '@bi/core';
import {
  BUSINESS_UNIT_NAME_MAX_LENGTH,
  type BusinessUnitCursor,
  type BusinessUnitListFilters,
  type CreateBusinessUnitInput,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  type UpdatableBusinessUnitFields,
} from '@bi/org';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../../cursors.js';

/**
 * Request validation for /v1/business-units, in the same two stages as
 * every other route: Zod for shape, then the domain parsers for ids.
 *
 * This is the boundary where a business unit name is trimmed. The
 * services and the database expect it already trimmed (see
 * docs/modules/org.md).
 */
const nameSchema = z.string().trim().min(1).max(BUSINESS_UNIT_NAME_MAX_LENGTH);

// -----------------------------------------------------------------------------
// GET /v1/business-units query
// -----------------------------------------------------------------------------

const listBusinessUnitsQuerySchema = z.object({
  legalEntityId: z.string().optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export type ListBusinessUnitsValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListBusinessUnitsQuery = {
  filters: BusinessUnitListFilters;
  cursor: BusinessUnitCursor | null;
  limit: number;
};

function validateBusinessUnitCursor(parsed: unknown): BusinessUnitCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  if (!('name' in parsed) || typeof parsed.name !== 'string') {
    throw new Error('cursor.name: expected string');
  }
  if (!('id' in parsed) || typeof parsed.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parseBusinessUnitId(parsed.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { name: parsed.name, id: idResult.value };
}

export function parseListBusinessUnitsQuery(
  raw: unknown,
): Result<ParsedListBusinessUnitsQuery, ListBusinessUnitsValidationError> {
  const shape = listBusinessUnitsQuerySchema.safeParse(raw);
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

  let cursor: BusinessUnitCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validateBusinessUnitCursor);
    if (!isOk(decoded)) {
      return err({ kind: 'InvalidCursor', details: decoded.error });
    }
    cursor = decoded.value;
  }

  const filters: BusinessUnitListFilters = { includeInactive: q.includeInactive };
  if (legalEntityId !== undefined) filters.legalEntityId = legalEntityId;

  return ok({ filters, cursor, limit: q.limit ?? DEFAULT_LIST_LIMIT });
}

// -----------------------------------------------------------------------------
// Path param
// -----------------------------------------------------------------------------

export type ParsedBusinessUnitIdParam =
  | { kind: 'ok'; id: BusinessUnitId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_business_unit_id'; details: InvalidIdError };

export function parseBusinessUnitIdPathParam(raw: unknown): ParsedBusinessUnitIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseBusinessUnitId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_business_unit_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}

// -----------------------------------------------------------------------------
// POST /v1/business-units body
// -----------------------------------------------------------------------------

const createBusinessUnitBodySchema = z
  .object({
    legalEntityId: z.string(),
    name: nameSchema,
    metadata: z.record(z.string(), z.unknown()).optional(),
    preset: z.string().min(1).optional(),
  })
  .strict();

export type CreateBusinessUnitValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError };

export function parseCreateBusinessUnitBody(
  raw: unknown,
): Result<CreateBusinessUnitInput, CreateBusinessUnitValidationError> {
  const shape = createBusinessUnitBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;

  const legalEntityIdResult = parseLegalEntityId(body.legalEntityId);
  if (!isOk(legalEntityIdResult)) {
    return err({ kind: 'InvalidLegalEntityId', details: legalEntityIdResult.error });
  }

  const input: CreateBusinessUnitInput = {
    legalEntityId: legalEntityIdResult.value,
    name: body.name,
  };
  if (body.metadata !== undefined) input.metadata = body.metadata;
  if (body.preset !== undefined) input.presetKey = body.preset;
  return ok(input);
}

// -----------------------------------------------------------------------------
// PATCH /v1/business-units/:id body
// -----------------------------------------------------------------------------

const updateBusinessUnitBodySchema = z
  .object({
    name: nameSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type UpdateBusinessUnitValidationError = {
  kind: 'InvalidBody';
  issues: z.core.$ZodIssue[];
};

export function parseUpdateBusinessUnitBody(
  raw: unknown,
): Result<Partial<UpdatableBusinessUnitFields>, UpdateBusinessUnitValidationError> {
  const shape = updateBusinessUnitBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const fields: Partial<UpdatableBusinessUnitFields> = {};
  if (shape.data.name !== undefined) fields.name = shape.data.name;
  if (shape.data.metadata !== undefined) fields.metadata = shape.data.metadata;
  return ok(fields);
}
