import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type StaffMemberId = string & { readonly __brand: 'StaffMemberId' };

/**
 * Parses a string as a `StaffMemberId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseStaffMemberId(input: string): Result<StaffMemberId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as StaffMemberId);
}

/**
 * Brands a string as a `StaffMemberId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeStaffMemberId(value: string): StaffMemberId {
  return value as StaffMemberId;
}
