import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type HandoverNoteId = string & { readonly __brand: 'HandoverNoteId' };

/**
 * Parses a string as a `HandoverNoteId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseHandoverNoteId(input: string): Result<HandoverNoteId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as HandoverNoteId);
}

/**
 * Brands a string as a `HandoverNoteId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeHandoverNoteId(value: string): HandoverNoteId {
  return value as HandoverNoteId;
}
