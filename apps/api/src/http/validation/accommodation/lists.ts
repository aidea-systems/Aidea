import { DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT } from '@bi/accommodation';
import { type InvalidIdError, type Result, err, isOk, ok } from '@bi/core';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../../cursors.js';

/**
 * What the accommodation list routes and path parameters share: a
 * cursor of the shape `{ <key>: string, id: uuid }`, the usual list
 * query, and an id in the path.
 */

export type ListQueryError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

/** A validator for a cursor `{ <key>: string, id }`, as every list here uses. */
export function cursorValidator<Key extends string, Id extends string>(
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

const simpleListQuerySchema = z.object({
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

/** `?includeInactive=&cursor=&limit=`, for a list ordered by one text key. */
export function parseSimpleListQuery<Key extends string, Id extends string>(
  raw: unknown,
  key: Key,
  parseId: (input: string) => Result<Id, InvalidIdError>,
): Result<
  {
    filters: { includeInactive: boolean };
    cursor: (Record<Key, string> & { id: Id }) | null;
    limit: number;
  },
  ListQueryError
> {
  const shape = simpleListQuerySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  const q = shape.data;
  let cursor: (Record<Key, string> & { id: Id }) | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, cursorValidator(key, parseId));
    if (!isOk(decoded)) return err({ kind: 'InvalidCursor', details: decoded.error });
    cursor = decoded.value;
  }
  return ok({
    filters: { includeInactive: q.includeInactive },
    cursor,
    limit: q.limit ?? DEFAULT_LIST_LIMIT,
  });
}

export type ParsedIdParam<Id> =
  | { kind: 'ok'; id: Id }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_id'; details: InvalidIdError };

/** The `:id` of a path, lifted into its branded type. */
export function parseIdParam<Id>(
  raw: unknown,
  parseId: (input: string) => Result<Id, InvalidIdError>,
): ParsedIdParam<Id> {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const id = parseId(shape.data.id);
  if (!isOk(id)) return { kind: 'invalid_id', details: id.error };
  return { kind: 'ok', id: id.value };
}
