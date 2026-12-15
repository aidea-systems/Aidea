import {
  type BusinessUnitId,
  type PeriodId,
  type Result,
  type TillCashMovementId,
  type TillShiftId,
  businessDateOf,
  err,
  getCurrentTenantContext,
  isOk,
  isValidUuid,
  negate,
  ok,
} from '@bi/core';
import type { Database, TenantTx } from '@bi/db';
import type { ReverseTransactionError } from '@bi/financial-api';
import type { StaffNotPermittedError } from '@bi/till-api';
import { CASH_MOVEMENT_TEXT_MAX_LENGTH, type CashMovement } from '../domain/cash-movement.js';
import {
  findCashMovementByClientRequestId,
  findCashMovementById,
  insertCashMovement,
  isCashMovementRaceViolation,
  newCashMovementId,
} from '../infrastructure/repositories/cash-movement-repository.js';
import { lockReceiptNumbering } from '../infrastructure/repositories/receipt-repository.js';
import { findTillRegisterById } from '../infrastructure/repositories/till-register-repository.js';
import { findOpenTillShift } from '../infrastructure/repositories/till-shift-repository.js';
import { TILL_MODULE_KEY } from '../module.js';
import { requireLoggedIn, requireStaffPermission, withRaceRetry } from './issuing-steps.js';
import type { RecordedCashMovement } from './record-cash-movement.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TillDeps } from './till-deps.js';

/**
 * `reason` is required: 1 to `CASH_MOVEMENT_TEXT_MAX_LENGTH`
 * characters, already trimmed. `clientRequestId` as for the movement
 * itself.
 */
export type ReverseCashMovementInput = {
  businessUnitId: BusinessUnitId;
  staffSessionToken: string;
  movementId: TillCashMovementId;
  reason: string;
  clientRequestId: string;
};

/**
 * Why a movement was not reversed.
 *
 *   - `CashMovementNotFound` also covers one of another business unit.
 *   - `CashMovementShiftClosed`: the shift the movement was recorded in
 *     is closed. Its count was made against what was recorded, so the
 *     record stands; what was wrong belongs in a closing note.
 *   - `ClientRequestIdAlreadyUsed`: the id was used for some other
 *     movement, so this is not a repeat of an earlier reversal of this
 *     one.
 */
export type ReverseCashMovementError =
  | { kind: 'StaffSessionNotValid' }
  | StaffNotPermittedError
  | BusinessUnitGateError
  | { kind: 'InvalidReversalReason' }
  | { kind: 'ClientRequestIdAlreadyUsed'; movementId: TillCashMovementId }
  | { kind: 'CashMovementNotFound'; movementId: TillCashMovementId }
  | { kind: 'CannotReverseAReversal'; movementId: TillCashMovementId }
  | {
      kind: 'CashMovementAlreadyReversed';
      movementId: TillCashMovementId;
      reversedByMovementId: TillCashMovementId;
    }
  | { kind: 'CashMovementShiftClosed'; movementId: TillCashMovementId; shiftId: TillShiftId }
  | { kind: 'AccountingPeriodClosed'; businessDate: Date; periodId: PeriodId }
  | { kind: 'LedgerRefused'; error: ReverseTransactionError };

async function reverseInTx(
  tx: TenantTx,
  deps: Pick<TillDeps, 'clock' | 'staffSessions' | 'businessUnits' | 'ledger'>,
  input: ReverseCashMovementInput,
): Promise<Result<RecordedCashMovement, ReverseCashMovementError>> {
  const ctx = getCurrentTenantContext();
  const { businessUnitId, clientRequestId, movementId, reason } = input;

  const who = await requireLoggedIn(tx, deps, businessUnitId, input.staffSessionToken);
  if (!isOk(who)) return err(who.error);

  // A repeat of this request must have produced a reversal of this
  // very movement.
  const asRepeat = (
    existing: CashMovement,
  ): Result<RecordedCashMovement, ReverseCashMovementError> =>
    existing.reversesMovementId === movementId
      ? ok({ movement: existing, repeated: true })
      : err({ kind: 'ClientRequestIdAlreadyUsed', movementId: existing.id });
  const existing = await findCashMovementByClientRequestId(tx, businessUnitId, clientRequestId);
  if (existing !== null) return asRepeat(existing);

  // Who may: taking cash back asks `take-back-cash` (ADR 0026, decision 16).
  const permitted = await requireStaffPermission(
    tx,
    deps,
    businessUnitId,
    input.staffSessionToken,
    'take-back-cash',
  );
  if (!isOk(permitted)) return err(permitted.error);

  const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
  if (!isOk(gate)) return err(gate.error);
  const unit = gate.value;

  const found = await findCashMovementById(tx, unit.id, movementId);
  if (found === null) {
    return err({ kind: 'CashMovementNotFound', movementId });
  }
  if (found.reversesMovementId !== null) {
    return err({ kind: 'CannotReverseAReversal', movementId });
  }
  const register = await findTillRegisterById(tx, unit.id, found.tillRegisterId);
  if (register === null) {
    // till_cash_movements_register_in_business_unit_fk says it exists.
    throw new Error(`reverseCashMovement: register of movement ${movementId} is missing`);
  }

  // The same lock as recording one and as closing the shift.
  await lockReceiptNumbering(tx, register.cashRegisterId);
  const reversedMeanwhile = await findCashMovementByClientRequestId(
    tx,
    businessUnitId,
    clientRequestId,
  );
  if (reversedMeanwhile !== null) return asRepeat(reversedMeanwhile);

  const original = await findCashMovementById(tx, unit.id, movementId);
  if (original === null) {
    throw new Error(`reverseCashMovement: movement ${movementId} disappeared mid-transaction`);
  }
  if (original.reversedByMovementId !== null) {
    return err({
      kind: 'CashMovementAlreadyReversed',
      movementId,
      reversedByMovementId: original.reversedByMovementId,
    });
  }

  // Only while its shift is the register's open one.
  const openShift = await findOpenTillShift(tx, register.id);
  if (openShift === null || openShift.id !== original.shiftId) {
    return err({ kind: 'CashMovementShiftClosed', movementId, shiftId: original.shiftId });
  }

  const occurredAt = deps.clock();
  const businessDate = businessDateOf(occurredAt, unit.timeZone, unit.businessDayStartHour);

  const reversed = await deps.ledger.reverseTransaction(tx, {
    transactionId: original.transactionId,
    effectiveDate: businessDate,
    reason,
    onBehalfOfModule: TILL_MODULE_KEY,
  });
  if (!isOk(reversed)) {
    const refusal = reversed.error;
    if (refusal.kind === 'PeriodNotOpen') {
      return err({ kind: 'AccountingPeriodClosed', businessDate, periodId: refusal.periodId });
    }
    return err({ kind: 'LedgerRefused', error: refusal });
  }

  const reversalId = await newCashMovementId(tx);
  await insertCashMovement(tx, {
    id: reversalId,
    tenantId: ctx.tenantId,
    businessUnitId: unit.id,
    legalEntityId: unit.legalEntityId,
    tillRegisterId: original.tillRegisterId,
    shiftId: original.shiftId,
    kind: original.kind,
    currency: original.amount.currency,
    amount: negate(original.amount).amount,
    description: original.description,
    occurredAt,
    staffMemberId: who.value.staffMemberId,
    staffName: who.value.name,
    clientRequestId,
    transactionId: reversed.value.id,
    reversesMovementId: original.id,
    reversalReason: reason,
  });

  const movement = await findCashMovementById(tx, unit.id, reversalId);
  if (movement === null) {
    throw new Error(`reverseCashMovement: movement ${reversalId} disappeared mid-transaction`);
  }
  return ok({ movement, repeated: false });
}

/**
 * Take a cash movement back (docs/modules/till.md, "CashMovement").
 * A movement is never edited. One entered wrongly is reversed by a
 * second record: the same kind, the amount with the opposite sign, the
 * reason, and the name of whoever reverses it. In the ledger the
 * movement's entry is reversed. The shift then expects what it would
 * have expected had the movement never been recorded.
 *
 * A movement is reversed at most once, a reversal cannot be reversed,
 * and **a movement can be reversed only while its shift is still
 * open**: once the drawer has been counted against what was recorded,
 * the record stands.
 *
 * Returns the reversal. Safe to repeat by `clientRequestId`, which must
 * be a UUID. Tenant context required.
 */
export async function reverseCashMovement(
  db: Database,
  deps: Pick<TillDeps, 'clock' | 'staffSessions' | 'businessUnits' | 'ledger'>,
  input: ReverseCashMovementInput,
): Promise<Result<RecordedCashMovement, ReverseCashMovementError>> {
  if (!isValidUuid(input.clientRequestId)) {
    throw new Error('reverseCashMovement: clientRequestId must be a UUID');
  }
  const reason = input.reason;
  if (
    reason.length === 0 ||
    reason.length > CASH_MOVEMENT_TEXT_MAX_LENGTH ||
    reason !== reason.trim()
  ) {
    return err({ kind: 'InvalidReversalReason' });
  }
  return withRaceRetry(db, (tx) => reverseInTx(tx, deps, input), isCashMovementRaceViolation);
}
