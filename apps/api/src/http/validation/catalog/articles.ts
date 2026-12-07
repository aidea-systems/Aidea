import {
  ARTICLE_NAME_MAX_LENGTH,
  type ArticleCursor,
  type ArticleListFilters,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  type UpdatableArticleFields,
} from '@bi/catalog';
import {
  type ArticleGroupId,
  type ArticleId,
  type InvalidIdError,
  type Money,
  type Result,
  type TaxClassId,
  err,
  isOk,
  money,
  ok,
  parseArticleGroupId,
  parseArticleId,
  parseTaxClassId,
} from '@bi/core';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../../cursors.js';
import { sortOrderSchema } from './article-groups.js';

/**
 * Request validation for the article routes of the catalog, in the
 * usual two stages: Zod for shape, then the domain parsers for ids.
 *
 * A price travels as `{ "amount": 250, "currency": "EUR" }`: integer
 * minor units, tax included, never negative.
 */
const nameSchema = z.string().trim().min(1).max(ARTICLE_NAME_MAX_LENGTH);

const priceSchema = z
  .object({
    amount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    currency: z.enum(['EUR', 'USD', 'HRK', 'GBP', 'CHF']),
  })
  .strict();

function toMoney(price: z.infer<typeof priceSchema>): Money {
  return money(BigInt(price.amount), price.currency);
}

// -----------------------------------------------------------------------------
// GET .../articles query
// -----------------------------------------------------------------------------

const listQuerySchema = z.object({
  articleGroupId: z.string().optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export type ListArticlesValidationError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidArticleGroupId'; details: InvalidIdError }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

export type ParsedListArticlesQuery = {
  filters: ArticleListFilters;
  cursor: ArticleCursor | null;
  limit: number;
};

function validateCursor(parsed: unknown): ArticleCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  if (!('name' in parsed) || typeof parsed.name !== 'string') {
    throw new Error('cursor.name: expected string');
  }
  if (!('id' in parsed) || typeof parsed.id !== 'string') {
    throw new Error('cursor.id: expected string');
  }
  const idResult = parseArticleId(parsed.id);
  if (!isOk(idResult)) {
    throw new Error('cursor.id: not a valid UUID');
  }
  return { name: parsed.name, id: idResult.value };
}

export function parseListArticlesQuery(
  raw: unknown,
): Result<ParsedListArticlesQuery, ListArticlesValidationError> {
  const shape = listQuerySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  }
  const q = shape.data;

  const filters: ArticleListFilters = { includeInactive: q.includeInactive };
  if (q.articleGroupId !== undefined) {
    const parsed = parseArticleGroupId(q.articleGroupId);
    if (!isOk(parsed)) {
      return err({ kind: 'InvalidArticleGroupId', details: parsed.error });
    }
    filters.articleGroupId = parsed.value;
  }

  let cursor: ArticleCursor | null = null;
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
// Path param
// -----------------------------------------------------------------------------

export type ParsedArticleIdParam =
  | { kind: 'ok'; id: ArticleId }
  | { kind: 'invalid_path_param' }
  | { kind: 'invalid_article_id'; details: InvalidIdError };

export function parseArticleIdPathParam(raw: unknown): ParsedArticleIdParam {
  const shape = z.object({ id: z.string() }).safeParse(raw);
  if (!shape.success) return { kind: 'invalid_path_param' };
  const idResult = parseArticleId(shape.data.id);
  if (!isOk(idResult)) return { kind: 'invalid_article_id', details: idResult.error };
  return { kind: 'ok', id: idResult.value };
}

// -----------------------------------------------------------------------------
// Bodies
// -----------------------------------------------------------------------------

export type ArticleBodyError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidArticleGroupId'; details: InvalidIdError }
  | { kind: 'InvalidTaxClassId'; details: InvalidIdError };

/**
 * `.strict()` rejects `businessUnitId` and `legalEntityId`: the unit is
 * the one in the path, and the legal entity is the unit's.
 */
const createBodySchema = z
  .object({
    articleGroupId: z.string(),
    name: nameSchema,
    price: priceSchema,
    taxClassId: z.string(),
    sortOrder: sortOrderSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type ParsedCreateArticleBody = {
  articleGroupId: ArticleGroupId;
  name: string;
  price: Money;
  taxClassId: TaxClassId;
  sortOrder?: number;
  metadata?: Record<string, unknown>;
};

export function parseCreateArticleBody(
  raw: unknown,
): Result<ParsedCreateArticleBody, ArticleBodyError> {
  const shape = createBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const b = shape.data;

  const groupId = parseArticleGroupId(b.articleGroupId);
  if (!isOk(groupId)) {
    return err({ kind: 'InvalidArticleGroupId', details: groupId.error });
  }
  const taxClassId = parseTaxClassId(b.taxClassId);
  if (!isOk(taxClassId)) {
    return err({ kind: 'InvalidTaxClassId', details: taxClassId.error });
  }

  const body: ParsedCreateArticleBody = {
    articleGroupId: groupId.value,
    name: b.name,
    price: toMoney(b.price),
    taxClassId: taxClassId.value,
  };
  if (b.sortOrder !== undefined) body.sortOrder = b.sortOrder;
  if (b.metadata !== undefined) body.metadata = b.metadata;
  return ok(body);
}

const updateBodySchema = z
  .object({
    articleGroupId: z.string().optional(),
    name: nameSchema.optional(),
    price: priceSchema.optional(),
    taxClassId: z.string().optional(),
    sortOrder: sortOrderSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export function parseUpdateArticleBody(
  raw: unknown,
): Result<Partial<UpdatableArticleFields>, ArticleBodyError> {
  const shape = updateBodySchema.safeParse(raw);
  if (!shape.success) {
    return err({ kind: 'InvalidBody', issues: shape.error.issues });
  }
  const b = shape.data;

  const fields: Partial<UpdatableArticleFields> = {};
  if (b.articleGroupId !== undefined) {
    const groupId = parseArticleGroupId(b.articleGroupId);
    if (!isOk(groupId)) {
      return err({ kind: 'InvalidArticleGroupId', details: groupId.error });
    }
    fields.articleGroupId = groupId.value;
  }
  if (b.taxClassId !== undefined) {
    const taxClassId = parseTaxClassId(b.taxClassId);
    if (!isOk(taxClassId)) {
      return err({ kind: 'InvalidTaxClassId', details: taxClassId.error });
    }
    fields.taxClassId = taxClassId.value;
  }
  if (b.name !== undefined) fields.name = b.name;
  if (b.price !== undefined) fields.price = toMoney(b.price);
  if (b.sortOrder !== undefined) fields.sortOrder = b.sortOrder;
  if (b.metadata !== undefined) fields.metadata = b.metadata;
  return ok(fields);
}
