import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type StayChargeId = string & { readonly __brand: 'StayChargeId' };

/**
 * Parses a string as a `StayChargeId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseStayChargeId(input: string): Result<StayChargeId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as StayChargeId);
}

/**
 * Brands a string as a `StayChargeId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeStayChargeId(value: string): StayChargeId {
  return value as StayChargeId;
}
