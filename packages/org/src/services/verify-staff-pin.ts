import { type BusinessUnitId, type Result, type StaffMemberId, err, ok } from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { MAX_FAILED_PIN_ATTEMPTS, PIN_LOCKOUT_MS, type Pin, verifyPinHash } from '../domain/pin.js';
import type { StaffMember } from '../domain/staff-member.js';
import { findBusinessUnitById } from '../infrastructure/repositories/business-unit-repository.js';
import {
  hasActiveAssignment,
  lockStaffMemberPinState,
  writeStaffPinState,
} from '../infrastructure/repositories/staff-member-repository.js';

/** `clock` gives the current time. Passed in so that lockouts can be tested without waiting. */
export type VerifyStaffPinDeps = { clock: () => Date };

export type VerifyStaffPinInput = {
  businessUnitId: BusinessUnitId;
  staffMemberId: StaffMemberId;
  pin: Pin;
};

/**
 * `StaffMemberNotFound` covers every reason this person cannot identify
 * themselves at this venue: no such person, deactivated, not assigned
 * here, or the venue missing or closed. The caller is not told which.
 *
 * `WrongPin.attemptsLeft` is how many more tries there are before a
 * lockout; the try that starts a lockout is reported as `StaffPinLocked`.
 */
export type VerifyStaffPinError =
  | { kind: 'StaffMemberNotFound'; staffMemberId: StaffMemberId; businessUnitId: BusinessUnitId }
  | { kind: 'WrongPin'; attemptsLeft: number }
  | { kind: 'StaffPinLocked'; lockedUntil: Date };

/**
 * Check a staff member's PIN at a business unit. See "Checking a PIN"
 * in docs/modules/org.md.
 *
 * A successful check says that this PIN belongs to this person at this
 * venue, now. It creates nothing; logging in at a till is
 * `startStaffSession`, which runs this same check and then stores a
 * session.
 *
 * The outcome of a wrong PIN (one more failed attempt, or a lockout) is
 * written in the same transaction and committed although the result is
 * an `err`: an `err` does not roll back, and it must not here.
 *
 * The staff member's row is locked first. Two checks for one person
 * therefore run one after the other, and each sees the count the
 * previous one left, so guessing in parallel gains nothing.
 */
export async function verifyStaffPin(
  db: Database,
  deps: VerifyStaffPinDeps,
  input: VerifyStaffPinInput,
): Promise<Result<StaffMember, VerifyStaffPinError>> {
  return withTenantTx(db, (tx) => verifyStaffPinInTx(tx, deps.clock(), input));
}

/**
 * The check itself, on a transaction the caller owns. For use inside
 * this package only (`verifyStaffPin`, `startStaffSession`).
 *
 * The caller must commit whatever this returns. On a wrong PIN it has
 * written the failed attempt and returns `err`; a caller that rolled
 * back on `err` would hand out unlimited guesses.
 */
export async function verifyStaffPinInTx(
  tx: TenantTx,
  now: Date,
  input: VerifyStaffPinInput,
): Promise<Result<StaffMember, VerifyStaffPinError>> {
  type Outcome = Result<StaffMember, VerifyStaffPinError>;
  const notFound: Outcome = err({
    kind: 'StaffMemberNotFound',
    staffMemberId: input.staffMemberId,
    businessUnitId: input.businessUnitId,
  });

  const state = await lockStaffMemberPinState(tx, input.staffMemberId);
  if (state === null || !state.member.isActive) {
    return notFound;
  }
  const unit = await findBusinessUnitById(tx, input.businessUnitId);
  if (unit === null || !unit.isActive) {
    return notFound;
  }
  if (!(await hasActiveAssignment(tx, input.staffMemberId, input.businessUnitId))) {
    return notFound;
  }

  // During a lockout the PIN is not looked at: a guess neither
  // succeeds nor extends the lockout.
  const lockedUntil = state.member.pinLockedUntil;
  if (lockedUntil !== null && lockedUntil.getTime() > now.getTime()) {
    return err({ kind: 'StaffPinLocked', lockedUntil });
  }

  if (await verifyPinHash(input.pin, state.pinHash)) {
    if (state.failedPinAttempts !== 0 || lockedUntil !== null) {
      await writeStaffPinState(tx, input.staffMemberId, {
        failedPinAttempts: 0,
        pinLockedUntil: null,
      });
    }
    return ok({ ...state.member, pinLockedUntil: null });
  }

  // A lockout that has run out leaves no failed attempts behind: the
  // count was reset when it started.
  const failedPinAttempts = state.failedPinAttempts + 1;
  if (failedPinAttempts >= MAX_FAILED_PIN_ATTEMPTS) {
    const newLockedUntil = new Date(now.getTime() + PIN_LOCKOUT_MS);
    await writeStaffPinState(tx, input.staffMemberId, {
      failedPinAttempts: 0,
      pinLockedUntil: newLockedUntil,
    });
    return err({ kind: 'StaffPinLocked', lockedUntil: newLockedUntil });
  }

  await writeStaffPinState(tx, input.staffMemberId, { failedPinAttempts, pinLockedUntil: null });
  return err({ kind: 'WrongPin', attemptsLeft: MAX_FAILED_PIN_ATTEMPTS - failedPinAttempts });
}
