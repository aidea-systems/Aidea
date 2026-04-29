import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type PartyTaxIdId = string & { readonly __brand: 'PartyTaxIdId' };

/**
 * Parses a string as a `PartyTaxIdId`. See `parseLegalEntityId` for the shared
 * pattern; the validation rules are identical (canonical UUID shape, lenient
 * on version/variant nibbles, raw input preserved on error).
 */
export function parsePartyTaxIdId(input: string): Result<PartyTaxIdId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as PartyTaxIdId);
}

/**
 * Brands a string as a `PartyTaxIdId` without validation. See `unsafeLegalEntityId`
 * for the escape-hatch policy.
 */
export function unsafePartyTaxIdId(value: string): PartyTaxIdId {
  return value as PartyTaxIdId;
}
