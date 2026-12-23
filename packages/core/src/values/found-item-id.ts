import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type FoundItemId = string & { readonly __brand: 'FoundItemId' };

/**
 * Parses a string as a `FoundItemId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseFoundItemId(input: string): Result<FoundItemId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as FoundItemId);
}

/**
 * Brands a string as a `FoundItemId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeFoundItemId(value: string): FoundItemId {
  return value as FoundItemId;
}
