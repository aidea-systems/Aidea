import {
  type BusinessUnitId,
  type Money,
  type Result,
  type TillShiftId,
  equals,
  err,
  isOk,
  money,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  TILL_SHIFT_CASH_MAX,
  TILL_SHIFT_NOTE_MAX_LENGTH,
  type TillShiftWithTotals,
} from '../domain/till-shift.js';
import { lockReceiptNumbering } from '../infrastructure/repositories/receipt-repository.js';
import { findTillRegisterById } from '../infrastructure/repositories/till-register-repository.js';
import {
  closeTillShiftRow,
  computeTillShiftTotals,
  findLastReceiptTimeOfShift,
  findTillShiftById,
} from '../infrastructure/repositories/till-shift-repository.js';
import { requireLoggedIn } from './issuing-steps.js';
import type { TillDeps } from './till-deps.js';

/**
 * `countedCash` is what was counted in the drawer, in minor units of
 * the shift's currency. `note`, when given, is 1 to
 * `TILL_SHIFT_NOTE_MAX_LENGTH` characters, already trimmed; it is
 * required when the count differs from the expected amount.
 */
export type CloseTillShiftInput = {
  businessUnitId: BusinessUnitId;
  staffSessionToken: string;
  shiftId: TillShiftId;
  countedCash: bigint;
  note?: string;
};

/**
 * Why a shift was not closed.
 *
 *   - `TillShiftNotFound` also covers a shift of another business unit.
 *   - `NoteRequiredForDifference` says what was expected and what was
 *     given, so that the note can explain the difference. Send the same
 *     count again with a note.
 */
export type CloseTillShiftError =
  | { kind: 'StaffSessionNotValid' }
  | { kind: 'InvalidCountedCash' }
  | { kind: 'InvalidClosingNote' }
  | { kind: 'TillShiftNotFound'; shiftId: TillShiftId }
  | { kind: 'TillShiftAlreadyClosed'; shiftId: TillShiftId; closedAt: Date }
  | {
      kind: 'NoteRequiredForDifference';
      shiftId: TillShiftId;
      expectedCash: Money;
      countedCash: Money;
    };

/**
 * Close a shift: count the cash in the drawer out
 * (docs/modules/till.md, "TillShift").
 *
 * The expected amount (the float, plus cash sales, minus cash
 * cancellations) is worked out here, under the register's numbering
 * lock, so that no receipt can be issued in the shift between the sum
 * and the close. It is stored with the count; the difference is the
 * two numbers. When they differ, a note is required.
 *
 * Anyone logged in at the till may close a shift, not only whoever
 * opened it. Closing asks nothing of the register's state: a shift on a
 * register that has since been deactivated can still be closed.
 *
 * A closed shift is closed for good. It cannot be reopened and its
 * count cannot be corrected; the database refuses any change to it.
 * Nothing is posted to the ledger: a difference is shown, not booked.
 *
 * Returns the closed shift with its totals. Tenant context required.
 */
export async function closeTillShift(
  db: Database,
  deps: Pick<TillDeps, 'clock' | 'staffSessions'>,
  input: CloseTillShiftInput,
): Promise<Result<TillShiftWithTotals, CloseTillShiftError>> {
  if (input.countedCash < 0n || input.countedCash > TILL_SHIFT_CASH_MAX) {
    return err({ kind: 'InvalidCountedCash' });
  }
  const note = input.note ?? null;
  if (
    note !== null &&
    (note.length === 0 || note.length > TILL_SHIFT_NOTE_MAX_LENGTH || note !== note.trim())
  ) {
    return err({ kind: 'InvalidClosingNote' });
  }

  type Outcome = Result<TillShiftWithTotals, CloseTillShiftError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const who = await requireLoggedIn(tx, deps, input.businessUnitId, input.staffSessionToken);
    if (!isOk(who)) return err(who.error);

    const shiftId = input.shiftId;
    const found = await findTillShiftById(tx, input.businessUnitId, shiftId);
    if (found === null) {
      return err({ kind: 'TillShiftNotFound', shiftId });
    }
    const register = await findTillRegisterById(tx, found.businessUnitId, found.tillRegisterId);
    if (register === null) {
      // till_shifts_register_in_business_unit_fk says it exists.
      throw new Error(`closeTillShift: register of shift ${shiftId} is missing`);
    }

    // The same lock a sale takes. What is read below stays true until
    // this transaction ends.
    await lockReceiptNumbering(tx, register.cashRegisterId);
    const shift = await findTillShiftById(tx, input.businessUnitId, shiftId);
    if (shift === null) {
      throw new Error(`closeTillShift: shift ${shiftId} disappeared mid-transaction`);
    }
    if (shift.closing !== null) {
      return err({ kind: 'TillShiftAlreadyClosed', shiftId, closedAt: shift.closing.at });
    }

    const totals = await computeTillShiftTotals(tx, shift);
    const countedCash = money(input.countedCash, shift.openingFloat.currency);
    if (!equals(countedCash, totals.expectedCash) && note === null) {
      return err({
        kind: 'NoteRequiredForDifference',
        shiftId,
        expectedCash: totals.expectedCash,
        countedCash,
      });
    }

    // A shift does not end before it began or before its last receipt,
    // whatever this server's clock says compared with the one that
    // wrote those times.
    const lastReceiptAt = await findLastReceiptTimeOfShift(tx, shift.id);
    const closedAt = [shift.openedAt, lastReceiptAt].reduce<Date>(
      (latest, other) => (other !== null && other > latest ? other : latest),
      deps.clock(),
    );

    const closed = await closeTillShiftRow(tx, shift.id, {
      closedAt,
      closedByStaffMemberId: who.value.staffMemberId,
      closedByName: who.value.name,
      expectedCash: totals.expectedCash.amount,
      countedCash: input.countedCash,
      closingNote: note,
    });
    if (closed === null) {
      throw new Error(`closeTillShift: shift ${shiftId} was closed under the lock by someone else`);
    }
    return ok({ shift: closed, totals });
  });
}
