import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type BusinessUnitId = string & { readonly __brand: 'BusinessUnitId' };

/**
 * Parses a string as a `BusinessUnitId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseBusinessUnitId(input: string): Result<BusinessUnitId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as BusinessUnitId);
}

/**
 * Brands a string as a `BusinessUnitId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeBusinessUnitId(value: string): BusinessUnitId {
  return value as BusinessUnitId;
}
