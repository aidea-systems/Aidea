import {
  type BusinessUnitId,
  type Result,
  type TillRegisterId,
  type TillShiftId,
  err,
  getCurrentTenantContext,
  isOk,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { TILL_SHIFT_CASH_MAX, type TillShift } from '../domain/till-shift.js';
import { lockReceiptNumbering } from '../infrastructure/repositories/receipt-repository.js';
import { findTillSettings } from '../infrastructure/repositories/till-settings-repository.js';
import {
  findOpenTillShift,
  insertTillShift,
} from '../infrastructure/repositories/till-shift-repository.js';
import { type RegisterError, requireLoggedIn, requireUsableRegister } from './issuing-steps.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TillDeps } from './till-deps.js';

/**
 * `openingFloat` is the cash in the drawer as counted by whoever opens
 * the shift, in minor units of the register's currency: the currency is
 * the register's and not the caller's to choose. Zero is allowed.
 */
export type OpenTillShiftInput = {
  businessUnitId: BusinessUnitId;
  staffSessionToken: string;
  tillRegisterId: TillRegisterId;
  openingFloat: bigint;
};

/**
 * Why a shift was not opened.
 *
 *   - `TillNotSetUp` and `TillRegisterNotUsable` are what a sale would
 *     be refused for; they are asked here so that a till that cannot
 *     sell says so at the start of the day.
 *   - `TillShiftAlreadyOpen` names the shift that is open.
 */
export type OpenTillShiftError =
  | { kind: 'StaffSessionNotValid' }
  | BusinessUnitGateError
  | { kind: 'InvalidOpeningFloat' }
  | { kind: 'TillNotSetUp'; businessUnitId: BusinessUnitId }
  | RegisterError
  | { kind: 'TillShiftAlreadyOpen'; tillRegisterId: TillRegisterId; shiftId: TillShiftId };

/**
 * Open a shift on a register: count the cash in its drawer in
 * (docs/modules/till.md, "TillShift"). From then on the register can
 * sell, and every receipt it issues belongs to this shift until someone
 * closes it.
 *
 * Anyone logged in at the till may open a shift; an OIB is not needed
 * for it. A register has at most one open shift: the check runs under
 * the register's numbering lock, and a unique index stands behind it.
 *
 * Nothing is posted to the ledger. The float is a record of what was
 * counted.
 *
 * Tenant context required.
 */
export async function openTillShift(
  db: Database,
  deps: Pick<TillDeps, 'clock' | 'staffSessions' | 'businessUnits' | 'cashRegisters'>,
  input: OpenTillShiftInput,
): Promise<Result<TillShift, OpenTillShiftError>> {
  if (input.openingFloat < 0n || input.openingFloat > TILL_SHIFT_CASH_MAX) {
    return err({ kind: 'InvalidOpeningFloat' });
  }

  type Outcome = Result<TillShift, OpenTillShiftError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();

    const who = await requireLoggedIn(tx, deps, input.businessUnitId, input.staffSessionToken);
    if (!isOk(who)) return err(who.error);

    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, input.businessUnitId);
    if (!isOk(gate)) return err(gate.error);
    const unit = gate.value;

    if ((await findTillSettings(tx, unit.id)) === null) {
      return err({ kind: 'TillNotSetUp', businessUnitId: unit.id });
    }
    const usable = await requireUsableRegister(tx, deps, unit.id, input.tillRegisterId, {
      linkedAccount: 'required',
    });
    if (!isOk(usable)) return err(usable.error);
    const { tillRegister, cashRegister } = usable.value;

    await lockReceiptNumbering(tx, cashRegister.id);
    const open = await findOpenTillShift(tx, tillRegister.id);
    if (open !== null) {
      return err({
        kind: 'TillShiftAlreadyOpen',
        tillRegisterId: tillRegister.id,
        shiftId: open.id,
      });
    }

    const shift = await insertTillShift(tx, {
      tenantId: ctx.tenantId,
      businessUnitId: unit.id,
      tillRegisterId: tillRegister.id,
      currency: cashRegister.currency,
      // Read under the lock, like a receipt's time of issue.
      openedAt: deps.clock(),
      openedByStaffMemberId: who.value.staffMemberId,
      openedByName: who.value.name,
      openingFloat: input.openingFloat,
    });
    return ok(shift);
  });
}
