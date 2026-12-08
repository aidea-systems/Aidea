import {
  type BusinessUnitId,
  type InvalidIdError,
  type InvalidTimeZoneError,
  type LegalEntityId,
  type Result,
  TIME_ZONE_MAX_LENGTH,
  err,
  isOk,
  ok,
  parseBusinessUnitId,
  parseLegalEntityId,
  parseTimeZone,
} from '@bi/core';
import {
  BUSINESS_UNIT_ADDRESS_MAX_LENGTH,
  BUSINESS_UNIT_CITY_MAX_LENGTH,
  BUSINESS_UNIT_NAME_MAX_LENGTH,
  type BusinessUnitCursor,
  type BusinessUnitListFilters,
  type CreateBusinessUnitInput,
  DEFAULT_LIST_LIMIT,
  INDUSTRIES,
  MAX_LIST_LIMIT,
  type UpdatableBusinessUnitFields,
} from '@bi/org';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../../cursors.js';

/**
 * Request validation for /v1/business-units, in the same two stages as
 * every other route: Zod for shape, then the domain parsers for ids.
 *
 * This is the boundary where a business unit's name, city and address
 * are trimmed. The services and the database expect them already
 * trimmed (see docs/modules/org.md). A city or address that is empty
 * after trimming is refused: on PATCH, `null` is how one is cleared.
 */
const nameSchema = z.string().trim().min(1).max(BUSINESS_UNIT_NAME_MAX_LENGTH);
const citySchema = z.string().trim().min(1).max(BUSINESS_UNIT_CITY_MAX_LENGTH);
const addressSchema = z.string().trim().min(1).max(BUSINESS_UNIT_ADDRESS_MAX_LENGTH);
const industrySchema = z.enum(INDUSTRIES);
/** A whole hour of the day, 0 (midnight) to 23. */
const businessDayStartHourSchema = z.number().int().min(0).max(23);
/**
 * A string here; whether it names a time zone is `parseTimeZone`'s
 * question, asked after Zod, so that a bad zone gets its own answer.
 * Not trimmed: a time zone is chosen from a list, not typed.
 */
const timeZoneSchema = z.string().min(1).max(TIME_ZONE_MAX_LENGTH);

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

/**
 * `industry` is required and also picks the preset of modules; there is
 * no `preset` field. `.strict()` refuses one, like any unknown key.
 */
const createBusinessUnitBodySchema = z
  .object({
    legalEntityId: z.string(),
    name: nameSchema,
    industry: industrySchema,
    parentUnitId: z.string().optional(),
    city: citySchema.optional(),
    address: addressSchema.optional(),
    businessDayStartHour: businessDayStartHourSchema.optional(),
    timeZone: timeZoneSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type CreateBusinessUnitValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidParentUnitId'; details: InvalidIdError }
  | { kind: 'InvalidTimeZone'; details: InvalidTimeZoneError };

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
    industry: body.industry,
  };
  if (body.parentUnitId !== undefined) {
    const parentUnitIdResult = parseBusinessUnitId(body.parentUnitId);
    if (!isOk(parentUnitIdResult)) {
      return err({ kind: 'InvalidParentUnitId', details: parentUnitIdResult.error });
    }
    input.parentUnitId = parentUnitIdResult.value;
  }
  if (body.city !== undefined) input.city = body.city;
  if (body.address !== undefined) input.address = body.address;
  if (body.businessDayStartHour !== undefined) {
    input.businessDayStartHour = body.businessDayStartHour;
  }
  if (body.timeZone !== undefined) {
    const timeZoneResult = parseTimeZone(body.timeZone);
    if (!isOk(timeZoneResult)) {
      return err({ kind: 'InvalidTimeZone', details: timeZoneResult.error });
    }
    input.timeZone = timeZoneResult.value;
  }
  if (body.metadata !== undefined) input.metadata = body.metadata;
  return ok(input);
}

// -----------------------------------------------------------------------------
// PATCH /v1/business-units/:id body
// -----------------------------------------------------------------------------

/**
 * `legalEntityId` and `parentUnitId` are create-only, so `.strict()`
 * refuses them here. `city` and `address` take `null` to clear the value.
 */
const updateBusinessUnitBodySchema = z
  .object({
    name: nameSchema.optional(),
    industry: industrySchema.optional(),
    city: citySchema.nullable().optional(),
    address: addressSchema.nullable().optional(),
    businessDayStartHour: businessDayStartHourSchema.optional(),
    timeZone: timeZoneSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type UpdateBusinessUnitValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidTimeZone'; details: InvalidTimeZoneError };

export function parseUpdateBusinessUnitBody(
  raw: unknown,
): Result<Partial<UpdatableBusinessUnitFields>, UpdateBusinessUnitValidationError> {
  const shape = updateBusinessUnitBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;
  const fields: Partial<UpdatableBusinessUnitFields> = {};
  if (body.name !== undefined) fields.name = body.name;
  if (body.industry !== undefined) fields.industry = body.industry;
  if (body.city !== undefined) fields.city = body.city;
  if (body.address !== undefined) fields.address = body.address;
  if (body.businessDayStartHour !== undefined) {
    fields.businessDayStartHour = body.businessDayStartHour;
  }
  if (body.timeZone !== undefined) {
    const timeZoneResult = parseTimeZone(body.timeZone);
    if (!isOk(timeZoneResult)) {
      return err({ kind: 'InvalidTimeZone', details: timeZoneResult.error });
    }
    fields.timeZone = timeZoneResult.value;
  }
  if (body.metadata !== undefined) fields.metadata = body.metadata;
  return ok(fields);
}
