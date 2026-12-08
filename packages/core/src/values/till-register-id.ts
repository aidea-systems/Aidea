import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type TillRegisterId = string & { readonly __brand: 'TillRegisterId' };

/**
 * Parses a string as a `TillRegisterId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseTillRegisterId(input: string): Result<TillRegisterId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as TillRegisterId);
}

/**
 * Brands a string as a `TillRegisterId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeTillRegisterId(value: string): TillRegisterId {
  return value as TillRegisterId;
}
