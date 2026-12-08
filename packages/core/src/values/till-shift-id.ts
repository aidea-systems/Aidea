import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type TillShiftId = string & { readonly __brand: 'TillShiftId' };

/**
 * Parses a string as a `TillShiftId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseTillShiftId(input: string): Result<TillShiftId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as TillShiftId);
}

/**
 * Brands a string as a `TillShiftId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeTillShiftId(value: string): TillShiftId {
  return value as TillShiftId;
}
