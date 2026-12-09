import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type TabLineId = string & { readonly __brand: 'TabLineId' };

/**
 * Parses a string as a `TabLineId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseTabLineId(input: string): Result<TabLineId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as TabLineId);
}

/**
 * Brands a string as a `TabLineId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeTabLineId(value: string): TabLineId {
  return value as TabLineId;
}
