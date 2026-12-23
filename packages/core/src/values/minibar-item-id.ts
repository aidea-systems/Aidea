import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type MinibarItemId = string & { readonly __brand: 'MinibarItemId' };

/**
 * Parses a string as a `MinibarItemId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseMinibarItemId(input: string): Result<MinibarItemId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as MinibarItemId);
}

/**
 * Brands a string as a `MinibarItemId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeMinibarItemId(value: string): MinibarItemId {
  return value as MinibarItemId;
}
