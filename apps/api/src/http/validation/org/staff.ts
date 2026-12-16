import {
  type BusinessUnitId,
  type InvalidIdError,
  type Oib,
  type OibError,
  type Result,
  type StaffMemberId,
  err,
  isOk,
  ok,
  parseBusinessUnitId,
  parseOib,
  parseStaffMemberId,
} from '@bi/core';
import {
  type CreateStaffMemberInput,
  DEFAULT_LIST_LIMIT,
  type InvalidPinError,
  MAX_LIST_LIMIT,
  type Pin,
  STAFF_NAME_MAX_LENGTH,
  STAFF_PERMISSIONS,
  type StaffMemberCursor,
  type StaffMemberListFilters,
  type UpdatableStaffMemberFields,
  parsePin,
} from '@bi/org';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../../cursors.js';

/**
 * Request validation for the staff routes, in the usual two stages: Zod
 * for shape, then the domain parsers for ids, the OIB and the PIN.
 *
 * A PIN is a secret. Its validation error says only what kind of
 * mistake it was (`too_short`, `too_long`, `not_digits`), never what
 * was typed, and nothing here echoes a PIN back.
 */
const nameSchema = z.string().trim().min(1).max(STAFF_NAME_MAX_LENGTH);

/** Bounded so that a request cannot carry megabytes in a PIN field. `parsePin` decides the rest. */
const pinSchema = z.string().max(64);

/** A staff member works at a handful of venues; the bound keeps a request finite. */
const businessUnitIdsSchema = z.array(z.string()).max(200);

// -----------------------------------------------------------------------------
// GET /v1/staff query
// -----------------------------------------------------------------------------

const listQuerySchema = z.object({
  businessUnitId: z.string().optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export type ListStaffValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidBusinessUnitId'; details: InvalidIdError }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListStaffQuery = {
  filters: StaffMemberListFilters;
  cursor: StaffMemberCursor | null;
  limit: number;
};

function validateCursor(parsed: unknown): StaffMemberCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  if (!('name' in parsed) || typeof parsed.name !== 'string') {
    throw new Error('cursor.name: expected string');
  }
  if (!('id' in parsed) || typeof parsed.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parseStaffMemberId(parsed.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { name: parsed.name, id: idResult.value };
}

export function parseListStaffQuery(
  raw: unknown,
): Result<ParsedListStaffQuery, ListStaffValidationError> {
  const shape = listQuerySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  }
  const q = shape.data;

  const filters: StaffMemberListFilters = { includeInactive: q.includeInactive };
  if (q.businessUnitId !== undefined) {
    const parsed = parseBusinessUnitId(q.businessUnitId);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidBusinessUnitId', details: parsed.error });
    }
    filters.businessUnitId = parsed.value;
  }

  let cursor: StaffMemberCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validateCursor);
    if (!isOk(decoded)) {
      return err({ kind: 'InvalidCursor', details: decoded.error });
    }
    cursor = decoded.value;
  }

  return ok({ filters, cursor, limit: q.limit ?? DEFAULT_LIST_LIMIT });
}

// -----------------------------------------------------------------------------
// Path params
// -----------------------------------------------------------------------------

export type ParsedStaffIdParam =
  | { kind: 'ok'; id: StaffMemberId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_staff_member_id'; details: InvalidIdError };

export function parseStaffIdPathParam(raw: unknown): ParsedStaffIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseStaffMemberId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_staff_member_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}

export type ParsedVerifyPinParams =
  | { kind: 'ok'; businessUnitId: BusinessUnitId; staffMemberId: StaffMemberId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_business_unit_id'; details: InvalidIdError }
  | { kind: 'invalid_staff_member_id'; details: InvalidIdError };

/** For `/v1/business-units/:unitId/staff/:id/verify-pin`. */
export function parseVerifyPinPathParams(raw: unknown): ParsedVerifyPinParams {
  const shape = z.object({ unitId: z.string(), id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const unitId = parseBusinessUnitId(shape.data.unitId);
  if (!isOk(unitId)) return { kind: 'invalid_business_unit_id', details: unitId.error };
  const staffId = parseStaffMemberId(shape.data.id);
  if (!isOk(staffId)) return { kind: 'invalid_staff_member_id', details: staffId.error };
  return { kind: 'ok', businessUnitId: unitId.value, staffMemberId: staffId.value };
}

export type ParsedUnitIdParam =
  | { kind: 'ok'; businessUnitId: BusinessUnitId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_business_unit_id'; details: InvalidIdError };

/** For `/v1/business-units/:unitId/staff-sessions/...`. */
export function parseUnitIdPathParam(raw: unknown): ParsedUnitIdParam {
  const shape = z.object({ unitId: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const unitId = parseBusinessUnitId(shape.data.unitId);
  if (!isOk(unitId)) return { kind: 'invalid_business_unit_id', details: unitId.error };
  return { kind: 'ok', businessUnitId: unitId.value };
}

// -----------------------------------------------------------------------------
// Bodies
// -----------------------------------------------------------------------------

/** `index` is the position of the offending id in `businessUnitIds`, from 0. */
export type StaffBodyError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidPin'; details: InvalidPinError }
  | { kind: 'InvalidOib'; details: OibError }
  | { kind: 'InvalidBusinessUnitId'; index: number; details: InvalidIdError };

function parseBusinessUnitIds(
  raw: readonly string[],
): Result<BusinessUnitId[], Extract<StaffBodyError, { kind: 'InvalidBusinessUnitId' }>> {
  const ids: BusinessUnitId[] = [];
  for (const [index, value] of raw.entries()) {
    const parsed = parseBusinessUnitId(value);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidBusinessUnitId', index, details: parsed.error });
    }
    ids.push(parsed.value);
  }
  return ok(ids);
}

// The closed list of staff permissions (ADR 0026, decision 16), the whole set each time.
const permissionsSchema = z.array(z.enum(STAFF_PERMISSIONS)).max(STAFF_PERMISSIONS.length);

const createBodySchema = z
  .object({
    name: nameSchema,
    pin: pinSchema,
    oib: z.string().optional(),
    businessUnitIds: businessUnitIdsSchema.optional(),
    permissions: permissionsSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export function parseCreateStaffBody(raw: unknown): Result<CreateStaffMemberInput, StaffBodyError> {
  const shape = createBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const b = shape.data;

  const pin = parsePin(b.pin);
  if (!isOk(pin)) {
    return err({ kind: 'InvalidPin', details: pin.error });
  }
  const input: CreateStaffMemberInput = { name: b.name, pin: pin.value };

  if (b.oib !== undefined) {
    const oib = parseOib(b.oib);
    if (!isOk(oib)) {
      return err({ kind: 'InvalidOib', details: oib.error });
    }
    input.oib = oib.value;
  }
  if (b.businessUnitIds !== undefined) {
    const ids = parseBusinessUnitIds(b.businessUnitIds);
    if (!isOk(ids)) return err(ids.error);
    input.businessUnitIds = ids.value;
  }
  if (b.permissions !== undefined) input.permissions = b.permissions;
  if (b.metadata !== undefined) input.metadata = b.metadata;
  return ok(input);
}

/**
 * `oib: null` removes the OIB; leaving the key out keeps it. `pin` is
 * not accepted here (`.strict()`): a PIN is changed through its own
 * endpoint.
 */
const updateBodySchema = z
  .object({
    name: nameSchema.optional(),
    oib: z.union([z.string(), z.null()]).optional(),
    businessUnitIds: businessUnitIdsSchema.optional(),
    permissions: permissionsSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export function parseUpdateStaffBody(
  raw: unknown,
): Result<Partial<UpdatableStaffMemberFields>, StaffBodyError> {
  const shape = updateBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const b = shape.data;

  const fields: Partial<UpdatableStaffMemberFields> = {};
  if (b.name !== undefined) fields.name = b.name;
  if (b.oib === null) {
    fields.oib = null;
  } else if (b.oib !== undefined) {
    const oib: Result<Oib, OibError> = parseOib(b.oib);
    if (!isOk(oib)) {
      return err({ kind: 'InvalidOib', details: oib.error });
    }
    fields.oib = oib.value;
  }
  if (b.businessUnitIds !== undefined) {
    const ids = parseBusinessUnitIds(b.businessUnitIds);
    if (!isOk(ids)) return err(ids.error);
    fields.businessUnitIds = ids.value;
  }
  if (b.permissions !== undefined) fields.permissions = b.permissions;
  if (b.metadata !== undefined) fields.metadata = b.metadata;
  return ok(fields);
}

const pinBodySchema = z.object({ pin: pinSchema }).strict();

export type PinBodyError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidPin'; details: InvalidPinError };

/** The body of both "set a new PIN" and "check a PIN": `{ "pin": "4821" }`. */
export function parsePinBody(raw: unknown): Result<Pin, PinBodyError> {
  const shape = pinBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const pin = parsePin(shape.data.pin);
  if (!isOk(pin)) {
    return err({ kind: 'InvalidPin', details: pin.error });
  }
  return ok(pin.value);
}

// -----------------------------------------------------------------------------
// GET /v1/business-units/:unitId/staff query
// -----------------------------------------------------------------------------

const venueStaffQuerySchema = z
  .object({
    includeInactive: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => v === 'true'),
  })
  .strict();

/** The venue's staff: only whether to include people who are deactivated. */
export function parseVenueStaffQuery(
  raw: unknown,
): Result<{ includeInactive: boolean }, { kind: 'InvalidQuery'; issues: z.ZodIssue[] }> {
  const shape = venueStaffQuerySchema.safeParse(raw ?? {});
  if (!shape.success) return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  return ok({ includeInactive: shape.data.includeInactive });
}
