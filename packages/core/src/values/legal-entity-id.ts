import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type LegalEntityId = string & { readonly __brand: 'LegalEntityId' };

/**
 * Parses a string as a `LegalEntityId`. Validates the canonical UUID format
 * only; does not check whether a row with this id exists. Use at external
 * boundaries (HTTP request bodies, external system payloads) where a string
 * of unknown provenance crosses into the system.
 *
 * Strict on shape (a 36-character UUID) but lenient on version/variant
 * nibbles — see `uuid-id.ts` for why. The error preserves the raw input
 * unchanged.
 */
export function parseLegalEntityId(input: string): Result<LegalEntityId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as LegalEntityId);
}

/**
 * Brands a string as a `LegalEntityId` without validation. Documented escape
 * hatch per ADR 0012; the `unsafe` prefix is deliberate friction. Legitimate
 * uses are limited to:
 *
 *   - Raw SQL results that bypass Drizzle's column-type bridge (rare).
 *   - Hand-fabricated test fixtures with deterministic UUIDs.
 *
 * Normal DB reads through Drizzle do NOT need this — the column type carries
 * the brand. Any other use warrants code-review scrutiny.
 */
export function unsafeLegalEntityId(value: string): LegalEntityId {
  return value as LegalEntityId;
}
