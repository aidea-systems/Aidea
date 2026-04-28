/**
 * Shared primitive for UUID-shaped branded ID types.
 *
 * Each entity in the domain has its own branded ID (`LegalEntityId`,
 * `PartyId`, ...) per ADR 0012. The brands are nominally distinct so they
 * can't be confused at the call site, but the underlying validation rule
 * is the same: a 36-character canonical UUID. This module owns that rule
 * and the shared `InvalidIdError` shape so we don't duplicate either.
 *
 * Validation is structural (is this a UUID?), not existential (does this
 * row exist?). Existence checks happen via repositories, not parsers.
 */

export type InvalidIdError = { kind: 'InvalidId'; input: string };

/**
 * Canonical UUID format: 8-4-4-4-12 hex characters separated by dashes,
 * total length 36, case-insensitive.
 *
 * Intentionally lenient on the version and variant nibbles. `gen_random_uuid()`
 * produces v4 today; future Postgres versions may produce v7. Test fixtures
 * also use deterministic patterns like `00000000-0000-0000-0000-000000000001`
 * (the SYSTEM_ACTOR_ID sentinel) where the version digit is 0. Locking down
 * to RFC-compliant version + variant nibbles would reject inputs we mint
 * ourselves.
 */
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(input: string): boolean {
  return UUID_REGEX.test(input);
}
