import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type ReceiptId = string & { readonly __brand: 'ReceiptId' };

/**
 * Parses a string as a `ReceiptId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseReceiptId(input: string): Result<ReceiptId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as ReceiptId);
}

/**
 * Brands a string as a `ReceiptId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeReceiptId(value: string): ReceiptId {
  return value as ReceiptId;
}
