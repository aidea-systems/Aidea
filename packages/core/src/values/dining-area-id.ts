import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type DiningAreaId = string & { readonly __brand: 'DiningAreaId' };

/**
 * Parses a string as a `DiningAreaId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseDiningAreaId(input: string): Result<DiningAreaId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as DiningAreaId);
}

/**
 * Brands a string as a `DiningAreaId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeDiningAreaId(value: string): DiningAreaId {
  return value as DiningAreaId;
}
