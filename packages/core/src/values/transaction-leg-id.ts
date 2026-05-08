import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type TransactionLegId = string & { readonly __brand: 'TransactionLegId' };

/**
 * Parses a string as a `TransactionLegId`. See `parseLegalEntityId` for
 * the shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseTransactionLegId(input: string): Result<TransactionLegId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as TransactionLegId);
}

/**
 * Brands a string as a `TransactionLegId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeTransactionLegId(value: string): TransactionLegId {
  return value as TransactionLegId;
}
