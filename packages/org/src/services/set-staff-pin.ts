import { type Result, type StaffMemberId, err, ok } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { type Pin, hashPin } from '../domain/pin.js';
import type { StaffMember } from '../domain/staff-member.js';
import {
  findStaffMemberById,
  lockStaffMemberPinState,
  writeStaffPinState,
} from '../infrastructure/repositories/staff-member-repository.js';
import { endOpenStaffSessionsOf } from '../infrastructure/repositories/staff-session-repository.js';

export type SetStaffPinError =
  | { kind: 'StaffMemberNotFound'; id: StaffMemberId }
  | { kind: 'CannotUpdateInactiveStaffMember'; id: StaffMemberId };

/**
 * Give a staff member a new PIN. The old one stops working at once.
 *
 * It also clears the count of wrong attempts and any lockout: this is
 * how a manager lets a locked-out colleague back in. The row is locked
 * for the write, so a PIN check running at the same moment either
 * finishes against the old PIN before this, or starts against the new
 * one after it.
 *
 * Every open session of the staff member ends with it, at every venue:
 * a PIN is changed because someone else may know the old one, and
 * whoever logged in with it must not stay logged in.
 *
 * The old PIN is not asked for. Whoever calls this is signed in to the
 * tenant, and that is the authority; roles are not enforced yet.
 *
 * An inactive staff member is rejected; reactivate them first.
 */
export async function setStaffPin(
  db: Database,
  id: StaffMemberId,
  pin: Pin,
): Promise<Result<StaffMember, SetStaffPinError>> {
  const pinHash = await hashPin(pin);

  type Outcome = Result<StaffMember, SetStaffPinError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const state = await lockStaffMemberPinState(tx, id);
    if (state === null) {
      return err({ kind: 'StaffMemberNotFound', id });
    }
    if (!state.member.isActive) {
      return err({ kind: 'CannotUpdateInactiveStaffMember', id });
    }

    await writeStaffPinState(tx, id, { failedPinAttempts: 0, pinLockedUntil: null, pinHash });
    await endOpenStaffSessionsOf(tx, id, 'pin_changed');

    const refreshed = await findStaffMemberById(tx, id);
    if (refreshed === null) {
      throw new Error(`setStaffPin: staff member ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
