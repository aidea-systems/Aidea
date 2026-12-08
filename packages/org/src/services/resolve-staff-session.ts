import type { BusinessUnitId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { StaffMember } from '../domain/staff-member.js';
import {
  STAFF_SESSION_TOKEN_MAX_LENGTH,
  type StaffSession,
  hashStaffSessionToken,
} from '../domain/staff-session.js';
import { findBusinessUnitById } from '../infrastructure/repositories/business-unit-repository.js';
import {
  findStaffMemberById,
  hasActiveAssignment,
} from '../infrastructure/repositories/staff-member-repository.js';
import { findOpenStaffSessionByTokenHash } from '../infrastructure/repositories/staff-session-repository.js';

export type ResolveStaffSessionInput = {
  businessUnitId: BusinessUnitId;
  token: string;
  /** The current time, from the caller's clock. */
  now: Date;
};

export type ResolvedStaffSession = {
  readonly session: StaffSession;
  readonly staffMember: StaffMember;
};

/**
 * Whose valid session is this, at this business unit, now? Returns
 * `null` for every way of not being valid, and never says which:
 *   - the token names no session, or one that was ended;
 *   - the session has expired;
 *   - it is a session at another business unit;
 *   - the staff member was deactivated or taken off this unit;
 *   - the business unit was deactivated.
 *
 * Nothing is copied into a session when it starts, so the last three
 * take effect at once, without anyone having to end the session.
 *
 * Runs on the caller's transaction and writes nothing, so a module can
 * call it at the start of its own work (through `StaffSessionLookup` in
 * `@bi/org-api`). RLS keeps it inside the caller's tenant: a token of
 * another tenant names no session here.
 */
export async function resolveStaffSession(
  tx: TenantTx,
  input: ResolveStaffSessionInput,
): Promise<ResolvedStaffSession | null> {
  if (input.token.length === 0 || input.token.length > STAFF_SESSION_TOKEN_MAX_LENGTH) {
    return null;
  }
  const session = await findOpenStaffSessionByTokenHash(tx, hashStaffSessionToken(input.token));
  if (session === null) return null;
  if (session.businessUnitId !== input.businessUnitId) return null;
  if (session.expiresAt.getTime() <= input.now.getTime()) return null;

  const staffMember = await findStaffMemberById(tx, session.staffMemberId);
  if (staffMember === null || !staffMember.isActive) return null;
  if (!(await hasActiveAssignment(tx, session.staffMemberId, session.businessUnitId))) return null;

  const unit = await findBusinessUnitById(tx, session.businessUnitId);
  if (unit === null || !unit.isActive) return null;

  return { session, staffMember };
}
