import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type HousekeepingTaskId = string & { readonly __brand: 'HousekeepingTaskId' };

/**
 * Parses a string as a `HousekeepingTaskId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseHousekeepingTaskId(input: string): Result<HousekeepingTaskId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as HousekeepingTaskId);
}

/**
 * Brands a string as a `HousekeepingTaskId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeHousekeepingTaskId(value: string): HousekeepingTaskId {
  return value as HousekeepingTaskId;
}
