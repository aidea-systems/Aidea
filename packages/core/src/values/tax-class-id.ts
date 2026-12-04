import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type TaxClassId = string & { readonly __brand: 'TaxClassId' };

/**
 * Parses a string as a `TaxClassId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseTaxClassId(input: string): Result<TaxClassId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as TaxClassId);
}

/**
 * Brands a string as a `TaxClassId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeTaxClassId(value: string): TaxClassId {
  return value as TaxClassId;
}
