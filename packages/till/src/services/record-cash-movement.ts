import {
  type AccountId,
  type BusinessUnitId,
  type PeriodId,
  type Result,
  type TillCashMovementId,
  type TillRegisterId,
  businessDateOf,
  err,
  getCurrentTenantContext,
  isOk,
  isValidUuid,
  money,
  ok,
} from '@bi/core';
import type { Database, TenantTx } from '@bi/db';
import type { PostTransactionError, PostTransactionLegInput } from '@bi/financial-api';
import {
  CASH_MOVEMENT_TEXT_MAX_LENGTH,
  type CashMovement,
  type CashMovementKind,
} from '../domain/cash-movement.js';
import { TILL_SHIFT_CASH_MAX } from '../domain/till-shift.js';
import {
  findCashMovementByClientRequestId,
  findCashMovementById,
  insertCashMovement,
  isCashMovementRaceViolation,
  newCashMovementId,
} from '../infrastructure/repositories/cash-movement-repository.js';
import { lockReceiptNumbering } from '../infrastructure/repositories/receipt-repository.js';
import { findTillSettings } from '../infrastructure/repositories/till-settings-repository.js';
import { TILL_MODULE_KEY } from '../module.js';
import {
  type NoOpenShiftError,
  type RegisterError,
  requireLoggedIn,
  requireOpenShift,
  requireUsableRegister,
  withRaceRetry,
} from './issuing-steps.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TillDeps } from './till-deps.js';

/**
 * What a client sends to record cash going into or out of a drawer.
 *
 * `amount` is in minor units of the register's currency and greater
 * than zero; which way the cash goes is the `kind`. `description` is 1
 * to `CASH_MOVEMENT_TEXT_MAX_LENGTH` characters, already trimmed, and
 * required for `paid_out`. `clientRequestId` is a UUID the client makes
 * up for this movement and sends again unchanged when it repeats the
 * request.
 */
export type RecordCashMovementInput = {
  businessUnitId: BusinessUnitId;
  staffSessionToken: string;
  tillRegisterId: TillRegisterId;
  kind: CashMovementKind;
  amount: bigint;
  description?: string;
  clientRequestId: string;
};

/**
 * Why a movement was not recorded.
 *
 *   - `CashMovementAccountNotSet`: the till's settings name no account
 *     for this kind (`safe` for cash to and from the safe, `paidOut`
 *     for a payout).
 *   - `ClientRequestIdAlreadyUsed`: the id belongs to a reversal, so
 *     this is not a repeat of an earlier request to record a movement.
 *   - `LedgerRefused`: the till's setup no longer fits the ledger, for
 *     example the safe account was deactivated since.
 */
export type RecordCashMovementError =
  | { kind: 'StaffSessionNotValid' }
  | BusinessUnitGateError
  | { kind: 'InvalidCashMovementAmount' }
  | { kind: 'InvalidCashMovementDescription' }
  | { kind: 'CashMovementDescriptionRequired'; movementKind: CashMovementKind }
  | { kind: 'ClientRequestIdAlreadyUsed'; movementId: TillCashMovementId }
  | { kind: 'TillNotSetUp'; businessUnitId: BusinessUnitId }
  | { kind: 'CashMovementAccountNotSet'; movementKind: CashMovementKind; role: 'safe' | 'paidOut' }
  | RegisterError
  | NoOpenShiftError
  | { kind: 'AccountingPeriodClosed'; businessDate: Date; periodId: PeriodId }
  | { kind: 'LedgerRefused'; error: PostTransactionError };

/** A movement as the services hand it back; `repeated` as for a receipt. */
export type RecordedCashMovement = {
  readonly movement: CashMovement;
  readonly repeated: boolean;
};

const LEDGER_DESCRIPTION: Readonly<Record<CashMovementKind, string>> = {
  to_safe: 'Cash taken from the till to the safe',
  from_safe: 'Cash brought from the safe to the till',
  paid_out: 'Paid out of the till',
};

async function recordInTx(
  tx: TenantTx,
  deps: Pick<TillDeps, 'clock' | 'staffSessions' | 'businessUnits' | 'cashRegisters' | 'ledger'>,
  input: RecordCashMovementInput,
): Promise<Result<RecordedCashMovement, RecordCashMovementError>> {
  const ctx = getCurrentTenantContext();
  const { businessUnitId, clientRequestId, kind } = input;
  const description = input.description ?? null;

  // Who. No OIB is needed: nothing here goes to the tax authority.
  const who = await requireLoggedIn(tx, deps, businessUnitId, input.staffSessionToken);
  if (!isOk(who)) return err(who.error);

  // Repeat.
  const asRepeat = (
    existing: CashMovement,
  ): Result<RecordedCashMovement, RecordCashMovementError> =>
    existing.reversesMovementId === null
      ? ok({ movement: existing, repeated: true })
      : err({ kind: 'ClientRequestIdAlreadyUsed', movementId: existing.id });
  const existing = await findCashMovementByClientRequestId(tx, businessUnitId, clientRequestId);
  if (existing !== null) return asRepeat(existing);

  const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
  if (!isOk(gate)) return err(gate.error);
  const unit = gate.value;

  // The account this kind is booked against, from the till's settings.
  const settings = await findTillSettings(tx, unit.id);
  if (settings === null) {
    return err({ kind: 'TillNotSetUp', businessUnitId: unit.id });
  }
  const role = kind === 'paid_out' ? 'paidOut' : 'safe';
  const otherAccountId: AccountId | null =
    role === 'paidOut' ? settings.paidOutAccountId : settings.safeAccountId;
  if (otherAccountId === null) {
    return err({ kind: 'CashMovementAccountNotSet', movementKind: kind, role });
  }

  // The drawer's side is the register's linked account.
  const usable = await requireUsableRegister(tx, deps, unit.id, input.tillRegisterId, {
    linkedAccount: 'required',
  });
  if (!isOk(usable)) return err(usable.error);
  const { tillRegister, cashRegister } = usable.value;
  const drawerAccountId = cashRegister.linkedAccountId;
  if (drawerAccountId === null) {
    throw new Error('recordCashMovement: a usable register has a linked account');
  }

  // The same lock a sale and a closing take: the movement is either in
  // the shift's count or refused.
  await lockReceiptNumbering(tx, cashRegister.id);
  const recordedMeanwhile = await findCashMovementByClientRequestId(
    tx,
    businessUnitId,
    clientRequestId,
  );
  if (recordedMeanwhile !== null) return asRepeat(recordedMeanwhile);

  const shift = await requireOpenShift(tx, tillRegister);
  if (!isOk(shift)) return err(shift.error);

  const occurredAt = deps.clock();
  const businessDate = businessDateOf(occurredAt, unit.timeZone, unit.businessDayStartHour);

  // Post, then store, as for a receipt: the entry names the movement as
  // its cause, so the id comes first.
  const movementId = await newCashMovementId(tx);
  const amount = money(input.amount, cashRegister.currency);
  const tags = {
    'org.unit_id': unit.id,
    'till.cash_movement_id': movementId,
    'till.cash_movement_kind': kind,
  };
  const drawer = (direction: 'debit' | 'credit'): PostTransactionLegInput => ({
    accountId: drawerAccountId,
    direction,
    amount,
    cashRegisterId: cashRegister.id,
    tags,
  });
  const other = (direction: 'debit' | 'credit'): PostTransactionLegInput => ({
    accountId: otherAccountId,
    direction,
    amount,
    tags,
  });
  // Cash into the drawer debits it; cash out of it credits it.
  const legs =
    kind === 'from_safe' ? [drawer('debit'), other('credit')] : [other('debit'), drawer('credit')];

  const posted = await deps.ledger.postTransaction(tx, {
    legalEntityId: unit.legalEntityId,
    effectiveDate: businessDate,
    description:
      description === null
        ? LEDGER_DESCRIPTION[kind]
        : `${LEDGER_DESCRIPTION[kind]}: ${description}`,
    sourceKind: 'module_document',
    sourceModule: TILL_MODULE_KEY,
    sourceId: movementId,
    legs,
  });
  if (!isOk(posted)) {
    const refusal = posted.error;
    if (refusal.kind === 'PeriodNotOpen') {
      return err({ kind: 'AccountingPeriodClosed', businessDate, periodId: refusal.periodId });
    }
    if (refusal.kind === 'SourceDocumentAlreadyPosted') {
      throw new Error(`recordCashMovement: new movement ${movementId} already has a ledger entry`);
    }
    return err({ kind: 'LedgerRefused', error: refusal });
  }

  await insertCashMovement(tx, {
    id: movementId,
    tenantId: ctx.tenantId,
    businessUnitId: unit.id,
    legalEntityId: unit.legalEntityId,
    tillRegisterId: tillRegister.id,
    shiftId: shift.value.id,
    kind,
    currency: cashRegister.currency,
    amount: input.amount,
    description,
    occurredAt,
    staffMemberId: who.value.staffMemberId,
    staffName: who.value.name,
    clientRequestId,
    transactionId: posted.value.id,
    reversesMovementId: null,
    reversalReason: null,
  });

  const movement = await findCashMovementById(tx, unit.id, movementId);
  if (movement === null) {
    throw new Error(`recordCashMovement: movement ${movementId} disappeared mid-transaction`);
  }
  return ok({ movement, repeated: false });
}

/**
 * Record cash going into or out of a register's drawer without a sale
 * (docs/modules/till.md, "CashMovement"; ADR 0022, "Cash movements").
 * Sole sanctioned entry point for creating movements; a reversal comes
 * from `reverseCashMovement`.
 *
 * In one transaction the movement is booked in the ledger and stored on
 * the register's open shift; an `err` result means nothing was written.
 *
 *   - `to_safe`: debit the safe account, credit the drawer.
 *   - `from_safe`: debit the drawer, credit the safe account.
 *   - `paid_out`: debit the paid-out account, credit the drawer. That
 *     account is an expense account, so the payout shows in the owner's
 *     overview as an expense of the venue. Cash the owner takes for
 *     himself is `to_safe`, not this.
 *
 * The drawer is the register's linked account, and that leg names the
 * register. The two other accounts come from the till's settings. From
 * here on the movement counts in what the shift expects in the drawer.
 *
 * Anyone logged in at the till may record a movement. A request with a
 * `clientRequestId` the unit has seen returns the movement recorded for
 * it, with `repeated: true`.
 *
 * Not checked: the limit of 700 EUR on cash paid to another business.
 * The till does not know who is paid.
 *
 * `clientRequestId` must be a UUID; anything else is a programming
 * error and throws. Tenant context required.
 */
export async function recordCashMovement(
  db: Database,
  deps: Pick<TillDeps, 'clock' | 'staffSessions' | 'businessUnits' | 'cashRegisters' | 'ledger'>,
  input: RecordCashMovementInput,
): Promise<Result<RecordedCashMovement, RecordCashMovementError>> {
  if (!isValidUuid(input.clientRequestId)) {
    throw new Error('recordCashMovement: clientRequestId must be a UUID');
  }
  if (input.amount <= 0n || input.amount > TILL_SHIFT_CASH_MAX) {
    return err({ kind: 'InvalidCashMovementAmount' });
  }
  const description = input.description;
  if (
    description !== undefined &&
    (description.length === 0 ||
      description.length > CASH_MOVEMENT_TEXT_MAX_LENGTH ||
      description !== description.trim())
  ) {
    return err({ kind: 'InvalidCashMovementDescription' });
  }
  if (input.kind === 'paid_out' && description === undefined) {
    return err({ kind: 'CashMovementDescriptionRequired', movementKind: input.kind });
  }
  return withRaceRetry(db, (tx) => recordInTx(tx, deps, input), isCashMovementRaceViolation);
}
