import {
  type InvalidIdError,
  type LegalEntityId,
  type PeriodId,
  type Result,
  err,
  isOk,
  ok,
  parseLegalEntityId,
  parsePeriodId,
} from '@bi/core';
import {
  type CreatePeriodInput,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  PERIOD_KINDS,
  PERIOD_STATUSES,
  type PeriodCursor,
  type PeriodKind,
  type PeriodListFilters,
  type PeriodStatus,
} from '@bi/financial';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../cursors.js';

/**
 * Two-stage validation for the period endpoints. Zod validates surface
 * shape (including the closed enums via `z.enum(PERIOD_KINDS)` and
 * `z.enum(PERIOD_STATUSES)` — derived from the const arrays so the
 * single source of truth lives in `tables/periods.ts`); domain parsers
 * (`parsePeriodId`, `parseLegalEntityId`, `decodeCursor`) lift validated
 * strings into branded values.
 *
 * Path UUIDs use `z.string()` then domain `parse*` per the codebase's
 * convention (Zod's `.uuid()` is RFC-strict and rejects sentinel-shaped
 * UUIDs).
 *
 * Date fields on the wire are `YYYY-MM-DD` strings (no time component).
 * `parseIsoDateString` constructs a UTC-midnight `Date` so the value
 * round-trips cleanly through Drizzle's `date(..., { mode: 'date' })`
 * driver back to the same calendar date.
 */

// Derive Zod enums from the const arrays so adding a new value doesn't
// silently leave the API behind.
const periodKindEnum = z.enum(PERIOD_KINDS);
const periodStatusEnum = z.enum(PERIOD_STATUSES);

/**
 * `YYYY-MM-DD` calendar date on the wire. Parsed to a JS `Date` at UTC
 * midnight. Leap-day / month-length validation is enforced (Feb 30
 * fails) by re-formatting the constructed Date and comparing back.
 */
const isoDateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u, 'date must be YYYY-MM-DD')
  .transform((s, ctx) => {
    const d = new Date(`${s}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
      ctx.addIssue({ code: 'custom', message: `invalid calendar date: ${s}` });
      return z.NEVER;
    }
    return d;
  });

/**
 * Multi-value `?status` query convention: comma-separated string lifted
 * to a `readonly PeriodStatus[]`. This is the canonical pattern for
 * multi-value query params in this codebase; future routes adopting
 * the same pattern should reference here.
 */
const statusMultiValue = z
  .string()
  .optional()
  .transform((s, ctx) => {
    if (s === undefined || s === '') return undefined;
    const parts = s.split(',').map((x) => x.trim());
    for (const p of parts) {
      if (!(PERIOD_STATUSES as readonly string[]).includes(p)) {
        ctx.addIssue({ code: 'custom', message: `unknown status: ${p}` });
        return z.NEVER;
      }
    }
    return parts as PeriodStatus[];
  });

export const listPeriodsQuerySchema = z.object({
  legalEntityId: z.string().optional(),
  periodKind: periodKindEnum.optional(),
  status: statusMultiValue,
  asOfDate: isoDateString.optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export type ListPeriodsValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListPeriodsQuery = {
  filters: PeriodListFilters;
  cursor: PeriodCursor | null;
  limit: number;
};

function validatePeriodCursor(parsed: unknown): PeriodCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.startDate !== 'string') {
    throw new Error('cursor.startDate: expected string');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(obj.startDate)) {
    throw new Error('cursor.startDate: expected YYYY-MM-DD');
  }
  if (typeof obj.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parsePeriodId(obj.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { startDate: obj.startDate, id: idResult.value };
}

export function parseListPeriodsQuery(
  raw: unknown,
): Result<ParsedListPeriodsQuery, ListPeriodsValidationError> {
  const shape = listPeriodsQuerySchema.safeParse(raw);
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

  let cursor: PeriodCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validatePeriodCursor);
    if (!isOk(decoded)) {
      return err({ kind: 'InvalidCursor', details: decoded.error });
    }
    cursor = decoded.value;
  }

  const filters: PeriodListFilters = {};
  if (legalEntityId !== undefined) filters.legalEntityId = legalEntityId;
  if (q.periodKind !== undefined) filters.periodKind = q.periodKind as PeriodKind;
  if (q.status !== undefined) filters.status = q.status;
  if (q.asOfDate !== undefined) filters.asOfDate = q.asOfDate;

  return ok({
    filters,
    cursor,
    limit: q.limit ?? DEFAULT_LIST_LIMIT,
  });
}

export type ParsedPeriodIdParam =
  | { kind: 'ok'; id: PeriodId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_period_id'; details: InvalidIdError };

export function parsePeriodIdPathParam(raw: unknown): ParsedPeriodIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parsePeriodId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_period_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}

/**
 * POST /v1/periods body. `.strict()` rejects unknown keys (notably
 * `status`, `closedAt`, `closedBy`, `lockedAt`, `lockedBy`, `createdBy`
 * — all server-derived).
 */
export const createPeriodBodySchema = z
  .object({
    legalEntityId: z.string(),
    periodKind: periodKindEnum,
    startDate: isoDateString,
    endDate: isoDateString,
    notes: z.union([z.string(), z.null()]).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type CreatePeriodValidationError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidLegalEntityId'; details: InvalidIdError };

export function parseCreatePeriodBody(
  raw: unknown,
): Result<CreatePeriodInput, CreatePeriodValidationError> {
  const shape = createPeriodBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body = shape.data;

  const legalEntityIdResult = parseLegalEntityId(body.legalEntityId);
  if (!isOk(legalEntityIdResult)) {
    return err({ kind: 'InvalidLegalEntityId', details: legalEntityIdResult.error });
  }

  const input: CreatePeriodInput = {
    legalEntityId: legalEntityIdResult.value,
    periodKind: body.periodKind as PeriodKind,
    startDate: body.startDate,
    endDate: body.endDate,
  };
  if (body.notes !== undefined) input.notes = body.notes;
  if (body.metadata !== undefined) input.metadata = body.metadata;
  return ok(input);
}

/**
 * Body for POST /v1/periods/:id/{close,lock} — optional `reason`.
 * Mirrors the `parseLifecycleBody` shape from `validation/lifecycle.ts`.
 */
const periodTransitionBodySchema = z.object({ reason: z.string().min(1).optional() }).strict();

export type PeriodTransitionValidationError = { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] };

export function parsePeriodTransitionBody(
  raw: unknown,
): Result<{ reason: string | undefined }, PeriodTransitionValidationError> {
  const candidate = raw === null || raw === undefined ? {} : raw;
  const parsed = periodTransitionBodySchema.safeParse(candidate);
  if (!parsed.success) {
    return err({ kind: 'InvalidBody', issues: parsed.error.issues });
  }
  return ok({ reason: parsed.data.reason });
}

/**
 * PATCH /v1/periods/:id/notes body — `notes: string | null`. Empty
 * string is accepted (empty-vs-null is treated as a meaningful
 * distinction by the service).
 */
export const updatePeriodNotesBodySchema = z
  .object({
    notes: z.union([z.string(), z.null()]),
  })
  .strict();

export type UpdatePeriodNotesValidationError = {
  kind: 'InvalidBody';
  issues: z.core.$ZodIssue[];
};

export function parseUpdatePeriodNotesBody(
  raw: unknown,
): Result<{ notes: string | null }, UpdatePeriodNotesValidationError> {
  const shape = updatePeriodNotesBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  return ok({ notes: shape.data.notes });
}
