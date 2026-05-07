import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type SourceRecordId = string & { readonly __brand: 'SourceRecordId' };

/**
 * Parses a string as a `SourceRecordId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseSourceRecordId(input: string): Result<SourceRecordId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as SourceRecordId);
}

/**
 * Brands a string as a `SourceRecordId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeSourceRecordId(value: string): SourceRecordId {
  return value as SourceRecordId;
}
