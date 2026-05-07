import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type PeriodId = string & { readonly __brand: 'PeriodId' };

/**
 * Parses a string as a `PeriodId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parsePeriodId(input: string): Result<PeriodId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as PeriodId);
}

/**
 * Brands a string as a `PeriodId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafePeriodId(value: string): PeriodId {
  return value as PeriodId;
}
