import {
  type DiningAreaId,
  type DiningTableId,
  type InvalidIdError,
  type Result,
  err,
  isOk,
  ok,
  parseDiningAreaId,
  parseDiningTableId,
} from '@bi/core';
import {
  DEFAULT_LIST_LIMIT,
  DINING_AREA_NAME_MAX_LENGTH,
  DINING_TABLE_LABEL_MAX_LENGTH,
  DINING_TABLE_SEATS_MAX,
  type DiningAreaCursor,
  type DiningAreaListFilters,
  type DiningTableCursor,
  type DiningTableListFilters,
  type DiningTableShape,
  type InvalidDiningTableShapeError,
  type InvalidTablePositionError,
  MAX_LIST_LIMIT,
  type TablePosition,
  type UpdatableDiningAreaFields,
  type UpdatableDiningTableFields,
  parseDiningTableShape,
  parseTablePosition,
} from '@bi/table-service';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../../cursors.js';

/**
 * Request validation for a venue's dining areas and tables, in the
 * usual two stages: Zod for shape, then the domain parsers for ids.
 * Names and labels are trimmed here, so the services store them as
 * they arrive.
 */

const sortOrderSchema = z.number().int().min(0).max(1_000_000);
const metadataSchema = z.record(z.string(), z.unknown());
const includeInactiveSchema = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

export type FloorBodyError = { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] };
export type FloorQueryError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidCursor'; details: InvalidCursorError }
  | { kind: 'InvalidDiningAreaId'; details: InvalidIdError };

/** A cursor of the shape `{ <key>: string, id: uuid }`, as every list here uses. */
function cursorValidator<Key extends string, Id extends string>(
  key: Key,
  parseId: (input: string) => Result<Id, InvalidIdError>,
): (parsed: unknown) => Record<Key, string> & { id: Id } {
  return (parsed) => {
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('cursor: not a plain object');
    }
    const record = parsed as Record<string, unknown>;
    const value = record[key];
    if (typeof value !== 'string') throw new Error(`cursor.${key}: expected string`);
    if (typeof record.id !== 'string') throw new Error('cursor.id: expected string');
    const id = parseId(record.id);
    if (!isOk(id)) throw new Error('cursor.id: not a valid UUID');
    return { [key]: value, id: id.value } as Record<Key, string> & { id: Id };
  };
}

// -----------------------------------------------------------------------------
// Path param
// -----------------------------------------------------------------------------

export type ParsedIdParam<Id> =
  | { kind: 'ok'; id: Id }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_id'; details: InvalidIdError };

function parseIdParam<Id>(
  raw: unknown,
  parseId: (input: string) => Result<Id, InvalidIdError>,
): ParsedIdParam<Id> {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const id = parseId(shape.data.id);
  if (!isOk(id)) return { kind: 'invalid_id', details: id.error };
  return { kind: 'ok', id: id.value };
}

export const parseDiningAreaIdPathParam = (raw: unknown): ParsedIdParam<DiningAreaId> =>
  parseIdParam(raw, parseDiningAreaId);
export const parseDiningTableIdPathParam = (raw: unknown): ParsedIdParam<DiningTableId> =>
  parseIdParam(raw, parseDiningTableId);

// -----------------------------------------------------------------------------
// Areas
// -----------------------------------------------------------------------------

const areaNameSchema = z.string().trim().min(1).max(DINING_AREA_NAME_MAX_LENGTH);

const listAreasQuerySchema = z.object({
  includeInactive: includeInactiveSchema,
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export function parseListDiningAreasQuery(
  raw: unknown,
): Result<
  { filters: DiningAreaListFilters; cursor: DiningAreaCursor | null; limit: number },
  FloorQueryError
> {
  const shape = listAreasQuerySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  const q = shape.data;

  let cursor: DiningAreaCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, cursorValidator('name', parseDiningAreaId));
    if (!isOk(decoded)) return err({ kind: 'InvalidCursor', details: decoded.error });
    cursor = decoded.value;
  }
  return ok({
    filters: { includeInactive: q.includeInactive },
    cursor,
    limit: q.limit ?? DEFAULT_LIST_LIMIT,
  });
}

const createAreaBodySchema = z
  .object({
    name: areaNameSchema,
    sortOrder: sortOrderSchema.optional(),
    metadata: metadataSchema.optional(),
  })
  .strict();

export type ParsedCreateDiningAreaBody = {
  name: string;
  sortOrder?: number;
  metadata?: Record<string, unknown>;
};

export function parseCreateDiningAreaBody(
  raw: unknown,
): Result<ParsedCreateDiningAreaBody, FloorBodyError> {
  const shape = createAreaBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const body: ParsedCreateDiningAreaBody = { name: shape.data.name };
  if (shape.data.sortOrder !== undefined) body.sortOrder = shape.data.sortOrder;
  if (shape.data.metadata !== undefined) body.metadata = shape.data.metadata;
  return ok(body);
}

const updateAreaBodySchema = z
  .object({
    name: areaNameSchema.optional(),
    sortOrder: sortOrderSchema.optional(),
    metadata: metadataSchema.optional(),
  })
  .strict();

export function parseUpdateDiningAreaBody(
  raw: unknown,
): Result<Partial<UpdatableDiningAreaFields>, FloorBodyError> {
  const shape = updateAreaBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const fields: Partial<UpdatableDiningAreaFields> = {};
  if (shape.data.name !== undefined) fields.name = shape.data.name;
  if (shape.data.sortOrder !== undefined) fields.sortOrder = shape.data.sortOrder;
  if (shape.data.metadata !== undefined) fields.metadata = shape.data.metadata;
  return ok(fields);
}

// -----------------------------------------------------------------------------
// Tables
// -----------------------------------------------------------------------------

const labelSchema = z.string().trim().min(1).max(DINING_TABLE_LABEL_MAX_LENGTH);
const seatsSchema = z.number().int().min(1).max(DINING_TABLE_SEATS_MAX);

const listTablesQuerySchema = z.object({
  diningAreaId: z.string().optional(),
  includeInactive: includeInactiveSchema,
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export function parseListDiningTablesQuery(
  raw: unknown,
): Result<
  { filters: DiningTableListFilters; cursor: DiningTableCursor | null; limit: number },
  FloorQueryError
> {
  const shape = listTablesQuerySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  const q = shape.data;

  const filters: DiningTableListFilters = { includeInactive: q.includeInactive };
  if (q.diningAreaId !== undefined) {
    const areaId = parseDiningAreaId(q.diningAreaId);
    if (!isOk(areaId)) return err({ kind: 'InvalidDiningAreaId', details: areaId.error });
    filters.diningAreaId = areaId.value;
  }

  let cursor: DiningTableCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, cursorValidator('label', parseDiningTableId));
    if (!isOk(decoded)) return err({ kind: 'InvalidCursor', details: decoded.error });
    cursor = decoded.value;
  }
  return ok({ filters, cursor, limit: q.limit ?? DEFAULT_LIST_LIMIT });
}

export type TableBodyError =
  | FloorBodyError
  | { kind: 'InvalidDiningAreaId'; details: InvalidIdError }
  | InvalidDiningTableShapeError
  | InvalidTablePositionError;

// A table's outline and place on a floor plan. Zod checks that they are
// a string and a pair of numbers; which shapes exist and where a plan
// ends are the domain's to say (`parseDiningTableShape`,
// `parseTablePosition`), so each has a 400 of its own.
const shapeSchema = z.string();
const positionSchema = z.object({ x: z.number(), y: z.number() }).strict().nullable();

/** The two plan fields of a body, lifted. `undefined` for a field the body did not give. */
function parsePlanFields(data: {
  shape?: string | undefined;
  position?: { x: number; y: number } | null | undefined;
}): Result<
  { shape?: DiningTableShape; position?: TablePosition | null },
  InvalidDiningTableShapeError | InvalidTablePositionError
> {
  const plan: { shape?: DiningTableShape; position?: TablePosition | null } = {};
  if (data.shape !== undefined) {
    const shape = parseDiningTableShape(data.shape);
    if (!isOk(shape)) return err(shape.error);
    plan.shape = shape.value;
  }
  if (data.position === null) plan.position = null;
  else if (data.position !== undefined) {
    const position = parseTablePosition(data.position);
    if (!isOk(position)) return err(position.error);
    plan.position = position.value;
  }
  return ok(plan);
}

const createTableBodySchema = z
  .object({
    diningAreaId: z.string(),
    label: labelSchema,
    seats: seatsSchema,
    sortOrder: sortOrderSchema.optional(),
    shape: shapeSchema.optional(),
    position: positionSchema.optional(),
    metadata: metadataSchema.optional(),
  })
  .strict();

export type ParsedCreateDiningTableBody = {
  diningAreaId: DiningAreaId;
  label: string;
  seats: number;
  sortOrder?: number;
  shape?: DiningTableShape;
  position?: TablePosition | null;
  metadata?: Record<string, unknown>;
};

export function parseCreateDiningTableBody(
  raw: unknown,
): Result<ParsedCreateDiningTableBody, TableBodyError> {
  const shape = createTableBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const areaId = parseDiningAreaId(shape.data.diningAreaId);
  if (!isOk(areaId)) return err({ kind: 'InvalidDiningAreaId', details: areaId.error });
  const plan = parsePlanFields(shape.data);
  if (!isOk(plan)) return err(plan.error);
  const body: ParsedCreateDiningTableBody = {
    diningAreaId: areaId.value,
    label: shape.data.label,
    seats: shape.data.seats,
    ...plan.value,
  };
  if (shape.data.sortOrder !== undefined) body.sortOrder = shape.data.sortOrder;
  if (shape.data.metadata !== undefined) body.metadata = shape.data.metadata;
  return ok(body);
}

const updateTableBodySchema = z
  .object({
    diningAreaId: z.string().optional(),
    label: labelSchema.optional(),
    seats: seatsSchema.optional(),
    sortOrder: sortOrderSchema.optional(),
    shape: shapeSchema.optional(),
    position: positionSchema.optional(),
    metadata: metadataSchema.optional(),
  })
  .strict();

export function parseUpdateDiningTableBody(
  raw: unknown,
): Result<Partial<UpdatableDiningTableFields>, TableBodyError> {
  const shape = updateTableBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const plan = parsePlanFields(shape.data);
  if (!isOk(plan)) return err(plan.error);
  const fields: Partial<UpdatableDiningTableFields> = { ...plan.value };
  if (shape.data.diningAreaId !== undefined) {
    const areaId = parseDiningAreaId(shape.data.diningAreaId);
    if (!isOk(areaId)) return err({ kind: 'InvalidDiningAreaId', details: areaId.error });
    fields.diningAreaId = areaId.value;
  }
  if (shape.data.label !== undefined) fields.label = shape.data.label;
  if (shape.data.seats !== undefined) fields.seats = shape.data.seats;
  if (shape.data.sortOrder !== undefined) fields.sortOrder = shape.data.sortOrder;
  if (shape.data.metadata !== undefined) fields.metadata = shape.data.metadata;
  return ok(fields);
}
