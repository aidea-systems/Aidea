import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type RatePlanId = string & { readonly __brand: 'RatePlanId' };

/**
 * Parses a string as a `RatePlanId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseRatePlanId(input: string): Result<RatePlanId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as RatePlanId);
}

/**
 * Brands a string as a `RatePlanId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeRatePlanId(value: string): RatePlanId {
  return value as RatePlanId;
}
