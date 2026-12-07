import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type BusinessPremisesId = string & { readonly __brand: 'BusinessPremisesId' };

/**
 * Parses a string as a `BusinessPremisesId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseBusinessPremisesId(input: string): Result<BusinessPremisesId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as BusinessPremisesId);
}

/**
 * Brands a string as a `BusinessPremisesId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeBusinessPremisesId(value: string): BusinessPremisesId {
  return value as BusinessPremisesId;
}
