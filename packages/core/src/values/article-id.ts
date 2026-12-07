import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type ArticleId = string & { readonly __brand: 'ArticleId' };

/**
 * Parses a string as a `ArticleId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseArticleId(input: string): Result<ArticleId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as ArticleId);
}

/**
 * Brands a string as a `ArticleId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeArticleId(value: string): ArticleId {
  return value as ArticleId;
}
