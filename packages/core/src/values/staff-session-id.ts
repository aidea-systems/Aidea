import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type StaffSessionId = string & { readonly __brand: 'StaffSessionId' };

/**
 * Parses a string as a `StaffSessionId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseStaffSessionId(input: string): Result<StaffSessionId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as StaffSessionId);
}

/**
 * Brands a string as a `StaffSessionId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeStaffSessionId(value: string): StaffSessionId {
  return value as StaffSessionId;
}
