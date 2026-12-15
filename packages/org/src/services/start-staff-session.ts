import {
  type BusinessUnitId,
  type Result,
  type StaffMemberId,
  err,
  getCurrentTenantContext,
  isOk,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { StaffMember } from '../domain/staff-member.js';
import {
  STAFF_SESSION_MAX_AGE_MS,
  type StaffSession,
  hashStaffSessionToken,
  newStaffSessionToken,
} from '../domain/staff-session.js';
import { findBusinessUnitById } from '../infrastructure/repositories/business-unit-repository.js';
import {
  findStaffMemberById,
  hasActiveAssignment,
} from '../infrastructure/repositories/staff-member-repository.js';
import { insertStaffSession } from '../infrastructure/repositories/staff-session-repository.js';
import { findUserProfile } from '../infrastructure/repositories/user-profile-repository.js';
import {
  type VerifyStaffPinDeps,
  type VerifyStaffPinError,
  type VerifyStaffPinInput,
  verifyStaffPinInTx,
} from './verify-staff-pin.js';

/**
 * A session that has just started. `token` is the only copy of the
 * token there will ever be: the database keeps its hash. Whoever
 * receives it must keep it and send it with later requests.
 */
export type StartedStaffSession = {
  readonly session: StaffSession;
  readonly token: string;
  readonly staffMember: StaffMember;
};

/**
 * Log a staff member in at a business unit. See "StaffSession" in
 * docs/modules/org.md.
 *
 * The PIN is checked exactly as `verifyStaffPin` checks it, in the same
 * transaction that stores the session: every answer for a wrong PIN, a
 * lockout or "no such staff member here" is the same, and a wrong PIN
 * is counted. Nothing but a correct PIN starts a session.
 *
 * Starting a session ends no other: a person can be logged in on two
 * tablets or at two venues.
 */
export async function startStaffSession(
  db: Database,
  deps: VerifyStaffPinDeps,
  input: VerifyStaffPinInput,
): Promise<Result<StartedStaffSession, VerifyStaffPinError>> {
  const now = deps.clock();
  type Outcome = Result<StartedStaffSession, VerifyStaffPinError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const checked = await verifyStaffPinInTx(tx, now, input);
    if (!isOk(checked)) {
      // Returned, not thrown: the failed attempt it wrote must be committed.
      return checked;
    }

    const token = newStaffSessionToken();
    const session = await insertStaffSession(tx, {
      tenantId: getCurrentTenantContext().tenantId,
      staffMemberId: input.staffMemberId,
      businessUnitId: input.businessUnitId,
      tokenHash: hashStaffSessionToken(token),
      startedAt: now,
      expiresAt: new Date(now.getTime() + STAFF_SESSION_MAX_AGE_MS),
    });
    return ok({ session, token, staffMember: checked.value });
  });
}

export type StartOwnStaffSessionError =
  | { kind: 'NotLinkedToStaff'; userId: string }
  | { kind: 'StaffMemberNotFound'; staffMemberId: StaffMemberId; businessUnitId: BusinessUnitId };

/**
 * Log in at a venue as oneself, with no PIN (ADR 0026, decision 15;
 * docs/modules/org.md, "StaffSession").
 *
 * The signed-in user's profile names the staff member they are; that
 * staff member gets an ordinary session at the venue, as a correct PIN
 * would give. Refused when the user is linked to nobody
 * (`NotLinkedToStaff`), and when the staff member cannot work at the
 * venue: inactive, not assigned, the venue missing or closed
 * (`StaffMemberNotFound`, one answer for all, as for a PIN).
 *
 * No PIN is looked at, so no try is counted and a PIN lockout does not
 * stop it: the person proved who they are by signing in. Who may ask
 * for this is the API's rule; a till device's account may not.
 *
 * Tenant context required. The token is returned once; never log it.
 */
export async function startOwnStaffSession(
  db: Database,
  deps: { clock: () => Date },
  input: { businessUnitId: BusinessUnitId; userId: string },
): Promise<Result<StartedStaffSession, StartOwnStaffSessionError>> {
  const now = deps.clock();
  return withTenantTx(
    db,
    async (tx): Promise<Result<StartedStaffSession, StartOwnStaffSessionError>> => {
      const profile = await findUserProfile(tx, input.userId);
      const staffMemberId = profile?.staffMemberId ?? null;
      if (staffMemberId === null) return err({ kind: 'NotLinkedToStaff', userId: input.userId });
      const notFound = err({
        kind: 'StaffMemberNotFound' as const,
        staffMemberId,
        businessUnitId: input.businessUnitId,
      });

      const member = await findStaffMemberById(tx, staffMemberId);
      if (member === null || !member.isActive) return notFound;
      const unit = await findBusinessUnitById(tx, input.businessUnitId);
      if (unit === null || !unit.isActive) return notFound;
      if (!(await hasActiveAssignment(tx, staffMemberId, input.businessUnitId))) return notFound;

      const token = newStaffSessionToken();
      const session = await insertStaffSession(tx, {
        tenantId: getCurrentTenantContext().tenantId,
        staffMemberId,
        businessUnitId: input.businessUnitId,
        tokenHash: hashStaffSessionToken(token),
        startedAt: now,
        expiresAt: new Date(now.getTime() + STAFF_SESSION_MAX_AGE_MS),
      });
      return ok({ session, token, staffMember: member });
    },
  );
}
