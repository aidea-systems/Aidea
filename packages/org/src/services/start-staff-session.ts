import { type Result, getCurrentTenantContext, isOk, ok } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { StaffMember } from '../domain/staff-member.js';
import {
  STAFF_SESSION_MAX_AGE_MS,
  type StaffSession,
  hashStaffSessionToken,
  newStaffSessionToken,
} from '../domain/staff-session.js';
import { insertStaffSession } from '../infrastructure/repositories/staff-session-repository.js';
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
