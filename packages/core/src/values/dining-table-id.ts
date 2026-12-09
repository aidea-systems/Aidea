import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type DiningTableId = string & { readonly __brand: 'DiningTableId' };

/**
 * Parses a string as a `DiningTableId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseDiningTableId(input: string): Result<DiningTableId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as DiningTableId);
}

/**
 * Brands a string as a `DiningTableId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeDiningTableId(value: string): DiningTableId {
  return value as DiningTableId;
}
