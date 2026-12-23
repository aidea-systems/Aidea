import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type MinibarCheckId = string & { readonly __brand: 'MinibarCheckId' };

/**
 * Parses a string as a `MinibarCheckId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseMinibarCheckId(input: string): Result<MinibarCheckId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as MinibarCheckId);
}

/**
 * Brands a string as a `MinibarCheckId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeMinibarCheckId(value: string): MinibarCheckId {
  return value as MinibarCheckId;
}
