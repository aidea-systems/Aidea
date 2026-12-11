import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type StayInvoiceId = string & { readonly __brand: 'StayInvoiceId' };

/**
 * Parses a string as a `StayInvoiceId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseStayInvoiceId(input: string): Result<StayInvoiceId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as StayInvoiceId);
}

/**
 * Brands a string as a `StayInvoiceId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeStayInvoiceId(value: string): StayInvoiceId {
  return value as StayInvoiceId;
}
