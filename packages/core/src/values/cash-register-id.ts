import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type CashRegisterId = string & { readonly __brand: 'CashRegisterId' };

/**
 * Parses a string as a `CashRegisterId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseCashRegisterId(input: string): Result<CashRegisterId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as CashRegisterId);
}

/**
 * Brands a string as a `CashRegisterId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeCashRegisterId(value: string): CashRegisterId {
  return value as CashRegisterId;
}
