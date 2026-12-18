import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type TaskId = string & { readonly __brand: 'TaskId' };

/**
 * Parses a string as a `TaskId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseTaskId(input: string): Result<TaskId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as TaskId);
}

/**
 * Brands a string as a `TaskId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeTaskId(value: string): TaskId {
  return value as TaskId;
}
