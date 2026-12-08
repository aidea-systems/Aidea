import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type TillCashMovementId = string & { readonly __brand: 'TillCashMovementId' };

/**
 * Parses a string as a `TillCashMovementId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseTillCashMovementId(input: string): Result<TillCashMovementId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as TillCashMovementId);
}

/**
 * Brands a string as a `TillCashMovementId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeTillCashMovementId(value: string): TillCashMovementId {
  return value as TillCashMovementId;
}
