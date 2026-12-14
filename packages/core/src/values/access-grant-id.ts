import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type AccessGrantId = string & { readonly __brand: 'AccessGrantId' };

/**
 * Parses a string as a `AccessGrantId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseAccessGrantId(input: string): Result<AccessGrantId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as AccessGrantId);
}

/**
 * Brands a string as a `AccessGrantId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeAccessGrantId(value: string): AccessGrantId {
  return value as AccessGrantId;
}
