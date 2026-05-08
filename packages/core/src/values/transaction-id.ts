import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type TransactionId = string & { readonly __brand: 'TransactionId' };

/**
 * Parses a string as a `TransactionId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseTransactionId(input: string): Result<TransactionId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as TransactionId);
}

/**
 * Brands a string as a `TransactionId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeTransactionId(value: string): TransactionId {
  return value as TransactionId;
}
