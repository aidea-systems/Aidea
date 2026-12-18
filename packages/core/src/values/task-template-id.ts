import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type TaskTemplateId = string & { readonly __brand: 'TaskTemplateId' };

/**
 * Parses a string as a `TaskTemplateId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseTaskTemplateId(input: string): Result<TaskTemplateId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as TaskTemplateId);
}

/**
 * Brands a string as a `TaskTemplateId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeTaskTemplateId(value: string): TaskTemplateId {
  return value as TaskTemplateId;
}
