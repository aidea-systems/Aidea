import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type ArticleGroupId = string & { readonly __brand: 'ArticleGroupId' };

/**
 * Parses a string as a `ArticleGroupId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseArticleGroupId(input: string): Result<ArticleGroupId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as ArticleGroupId);
}

/**
 * Brands a string as a `ArticleGroupId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeArticleGroupId(value: string): ArticleGroupId {
  return value as ArticleGroupId;
}
