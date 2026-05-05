/**
 * Shared helpers for repository search/listing query construction.
 *
 * Extracted in Session 1.3a when `escapeIlikePattern` got its second
 * consumer (`account-repository.ts` alongside `party-repository.ts`).
 * ILIKE escaping rules are identical across entities — there is no
 * entity-specific variant.
 */

/**
 * Escape `\`, `_`, and `%` for use inside an ILIKE pattern. A literal `%`
 * in user input would otherwise become a wildcard, turning a search for
 * "100% pure" into a much broader match. Drizzle parameterizes the
 * resulting pattern, so the escaping is purely about LIKE semantics.
 */
export function escapeIlikePattern(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/[_%]/g, '\\$&');
}
