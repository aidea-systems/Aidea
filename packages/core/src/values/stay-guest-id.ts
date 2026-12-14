import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type StayGuestId = string & { readonly __brand: 'StayGuestId' };

/**
 * Parses a string as a `StayGuestId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseStayGuestId(input: string): Result<StayGuestId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as StayGuestId);
}

/**
 * Brands a string as a `StayGuestId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeStayGuestId(value: string): StayGuestId {
  return value as StayGuestId;
}
