import {
  ARTICLE_GROUP_NAME_MAX_LENGTH,
  type ArticleGroupCursor,
  type ArticleGroupListFilters,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  type UpdatableArticleGroupFields,
} from '@bi/catalog';
import {
  type ArticleGroupId,
  type InvalidIdError,
  type Result,
  err,
  isOk,
  ok,
  parseArticleGroupId,
} from '@bi/core';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../../cursors.js';

/**
 * Request validation for the article-group routes of the catalog. The
 * business unit comes from the path and has been checked by the module
 * guard; nothing here repeats that.
 *
 * The name is trimmed here; the services and the database expect it
 * already trimmed.
 */
const nameSchema = z.string().trim().min(1).max(ARTICLE_GROUP_NAME_MAX_LENGTH);

/** Shared with the article routes: a whole number from 0, bounded so it fits the column. */
export const sortOrderSchema = z.number().int().min(0).max(1_000_000);

// -----------------------------------------------------------------------------
// GET .../article-groups query
// -----------------------------------------------------------------------------

const listQuerySchema = z.object({
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export type ListArticleGroupsValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListArticleGroupsQuery = {
  filters: ArticleGroupListFilters;
  cursor: ArticleGroupCursor | null;
  limit: number;
};

function validateCursor(parsed: unknown): ArticleGroupCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  if (!('name' in parsed) || typeof parsed.name !== 'string') {
    throw new Error('cursor.name: expected string');
  }
  if (!('id' in parsed) || typeof parsed.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parseArticleGroupId(parsed.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { name: parsed.name, id: idResult.value };
}

export function parseListArticleGroupsQuery(
  raw: unknown,
): Result<ParsedListArticleGroupsQuery, ListArticleGroupsValidationError> {
  const shape = listQuerySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  }
  const q = shape.data;

  let cursor: ArticleGroupCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validateCursor);
    if (!isOk(decoded)) {
      return err({ kind: 'InvalidCursor', details: decoded.error });
    }
    cursor = decoded.value;
  }

  return ok({
    filters: { includeInactive: q.includeInactive },
    cursor,
    limit: q.limit ?? DEFAULT_LIST_LIMIT,
  });
}

// -----------------------------------------------------------------------------
// Path param
// -----------------------------------------------------------------------------

export type ParsedArticleGroupIdParam =
  | { kind: 'ok'; id: ArticleGroupId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_article_group_id'; details: InvalidIdError };

export function parseArticleGroupIdPathParam(raw: unknown): ParsedArticleGroupIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseArticleGroupId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_article_group_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}

// -----------------------------------------------------------------------------
// Bodies
// -----------------------------------------------------------------------------

const createBodySchema = z
  .object({
    name: nameSchema,
    sortOrder: sortOrderSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type ArticleGroupBodyError = { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] };

/** The business unit is not in the body: it is the one in the path. */
export type ParsedCreateArticleGroupBody = {
  name: string;
  sortOrder?: number;
  metadata?: Record<string, unknown>;
};

export function parseCreateArticleGroupBody(
  raw: unknown,
): Result<ParsedCreateArticleGroupBody, ArticleGroupBodyError> {
  const shape = createBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const body: ParsedCreateArticleGroupBody = { name: shape.data.name };
  if (shape.data.sortOrder !== undefined) body.sortOrder = shape.data.sortOrder;
  if (shape.data.metadata !== undefined) body.metadata = shape.data.metadata;
  return ok(body);
}

const updateBodySchema = z
  .object({
    name: nameSchema.optional(),
    sortOrder: sortOrderSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export function parseUpdateArticleGroupBody(
  raw: unknown,
): Result<Partial<UpdatableArticleGroupFields>, ArticleGroupBodyError> {
  const shape = updateBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const fields: Partial<UpdatableArticleGroupFields> = {};
  if (shape.data.name !== undefined) fields.name = shape.data.name;
  if (shape.data.sortOrder !== undefined) fields.sortOrder = shape.data.sortOrder;
  if (shape.data.metadata !== undefined) fields.metadata = shape.data.metadata;
  return ok(fields);
}
