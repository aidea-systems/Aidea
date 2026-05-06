import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type BankAccountId = string & { readonly __brand: 'BankAccountId' };

/**
 * Parses a string as a `BankAccountId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseBankAccountId(input: string): Result<BankAccountId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as BankAccountId);
}

/**
 * Brands a string as a `BankAccountId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeBankAccountId(value: string): BankAccountId {
  return value as BankAccountId;
}
