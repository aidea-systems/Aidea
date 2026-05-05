import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type AccountId = string & { readonly __brand: 'AccountId' };

/**
 * Parses a string as an `AccountId`. See `parseLegalEntityId` for the shared
 * pattern; the validation rules are identical (canonical UUID shape, lenient
 * on version/variant nibbles, raw input preserved on error).
 */
export function parseAccountId(input: string): Result<AccountId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as AccountId);
}

/**
 * Brands a string as an `AccountId` without validation. See `unsafeLegalEntityId`
 * for the escape-hatch policy.
 */
export function unsafeAccountId(value: string): AccountId {
  return value as AccountId;
}
