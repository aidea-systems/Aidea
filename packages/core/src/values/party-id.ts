import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type PartyId = string & { readonly __brand: 'PartyId' };

/**
 * Parses a string as a `PartyId`. See `parseLegalEntityId` for the shared
 * pattern; the validation rules are identical (canonical UUID shape, lenient
 * on version/variant nibbles, raw input preserved on error).
 */
export function parsePartyId(input: string): Result<PartyId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as PartyId);
}

/**
 * Brands a string as a `PartyId` without validation. See `unsafeLegalEntityId`
 * for the escape-hatch policy.
 */
export function unsafePartyId(value: string): PartyId {
  return value as PartyId;
}
