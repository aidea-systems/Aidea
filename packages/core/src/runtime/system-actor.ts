/**
 * Sentinel UUID for system-originated work — adapter ingestion, scheduled
 * jobs, opening-balance imports, period closing, fixture loading. See ADR 0010.
 *
 * This value is NOT inserted into auth.users. It is an application-layer
 * convention; it never authenticates and is not a Supabase principal. Audit
 * columns and `created_by` fields recording this UUID mean "performed by a
 * system actor, not a human."
 *
 * Always use this constant; never hard-code the literal UUID elsewhere.
 */
export const SYSTEM_ACTOR_ID = '00000000-0000-0000-0000-000000000001' as const;

export function isSystemActor(userId: string): boolean {
  return userId === SYSTEM_ACTOR_ID;
}
