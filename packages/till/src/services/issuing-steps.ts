import {
  type BusinessUnitId,
  type Oib,
  type Result,
  type StaffMemberId,
  type TillRegisterId,
  businessDateOf,
  err,
  isOk,
  localCalendarDateOf,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import type { CashRegisterSummary } from '@bi/financial-api';
import type { BusinessUnitSummary } from '@bi/org-api';
import type {
  NoOpenShiftError,
  OperatorError,
  RegisterError,
  StaffNotPermittedError,
  TillRegisterNotUsableReason,
} from '@bi/till-api';
import type { ReceiptWithDetails } from '../domain/receipt.js';
import type { TillRegister } from '../domain/till-register.js';
import type { TillShift, TillShiftActor } from '../domain/till-shift.js';
import {
  findLastReceiptNumber,
  isReceiptRaceViolation,
} from '../infrastructure/repositories/receipt-repository.js';
import {
  findRegisterYear,
  findTillRegisterById,
} from '../infrastructure/repositories/till-register-repository.js';
import { findOpenTillShift } from '../infrastructure/repositories/till-shift-repository.js';
import { fiscalizeReceipt } from './fiscalize-receipt.js';
import type { TillDeps } from './till-deps.js';

/**
 * The steps that issuing a sale and issuing a cancellation have in
 * common (docs/modules/till.md, "Issuing a receipt" and "Cancelling a
 * receipt"). Both are receipts: the same person stands at the till, the
 * same register gives the number, and the same thing happens after the
 * commit.
 */

// ---------------------------------------------------------------------------
// Who.
// ---------------------------------------------------------------------------

/** The person a receipt is issued by, as it is copied onto the receipt. */
export type Operator = {
  readonly staffMemberId: StaffMemberId;
  readonly name: string;
  readonly oib: Oib;
};

// The error types of these steps are defined in `@bi/till-api`: a
// module that has the till issue a receipt for it is refused for the
// same reasons.
export type { NoOpenShiftError, OperatorError, RegisterError, TillRegisterNotUsableReason };

/**
 * The staff session decides who is at the till; a PIN is never part of
 * a receipt request. The staff member needs an OIB: it is a mandatory
 * field of the receipt message (ADR 0022, decision 1).
 */
export async function requireOperator(
  tx: TenantTx,
  deps: Pick<TillDeps, 'clock' | 'staffSessions'>,
  businessUnitId: BusinessUnitId,
  staffSessionToken: string,
): Promise<Result<Operator, OperatorError>> {
  const holder = await deps.staffSessions.resolveStaffSession(tx, {
    businessUnitId,
    token: staffSessionToken,
    now: deps.clock(),
  });
  if (holder === null) {
    return err({ kind: 'StaffSessionNotValid' });
  }
  if (holder.oib === null) {
    return err({ kind: 'StaffMemberHasNoOib', staffMemberId: holder.staffMemberId });
  }
  return ok({ staffMemberId: holder.staffMemberId, name: holder.name, oib: holder.oib });
}

/**
 * Whether the staff member at the till holds a permission (ADR 0026,
 * decision 16): asked by the steps that take something back. The
 * session is read again rather than carried from `requireOperator`, so
 * a receipt's operator stays what is copied onto the receipt. A session
 * that is not valid answers as it would anywhere else.
 */
export async function requireStaffPermission(
  tx: TenantTx,
  deps: Pick<TillDeps, 'clock' | 'staffSessions'>,
  businessUnitId: BusinessUnitId,
  staffSessionToken: string,
  permission: StaffNotPermittedError['permission'],
): Promise<Result<void, StaffNotPermittedError | { kind: 'StaffSessionNotValid' }>> {
  const holder = await deps.staffSessions.resolveStaffSession(tx, {
    businessUnitId,
    token: staffSessionToken,
    now: deps.clock(),
  });
  if (holder === null) return err({ kind: 'StaffSessionNotValid' });
  if (!holder.permissions.includes(permission)) {
    return err({ kind: 'StaffNotPermitted', staffMemberId: holder.staffMemberId, permission });
  }
  return ok(undefined);
}

/**
 * Who is at the till, for something that is not a receipt: opening or
 * closing a shift. A valid staff session is enough; no OIB is asked
 * for, because nothing here goes to the tax authority.
 */
export async function requireLoggedIn(
  tx: TenantTx,
  deps: Pick<TillDeps, 'clock' | 'staffSessions'>,
  businessUnitId: BusinessUnitId,
  staffSessionToken: string,
): Promise<Result<TillShiftActor, { kind: 'StaffSessionNotValid' }>> {
  const holder = await deps.staffSessions.resolveStaffSession(tx, {
    businessUnitId,
    token: staffSessionToken,
    now: deps.clock(),
  });
  if (holder === null) {
    return err({ kind: 'StaffSessionNotValid' });
  }
  return ok({ staffMemberId: holder.staffMemberId, name: holder.name });
}

// ---------------------------------------------------------------------------
// Where.
// ---------------------------------------------------------------------------

export type UsableRegister = {
  readonly tillRegister: TillRegister;
  readonly cashRegister: CashRegisterSummary;
};

/**
 * The register a receipt is issued from: attached to this unit and
 * active here, active in the financial core, in active premises.
 *
 * A sale also needs the register's linked ledger account, which is
 * where its cash goes. A cancellation does not: its ledger entry is a
 * reversal and uses the accounts of the original.
 */
export async function requireUsableRegister(
  tx: TenantTx,
  deps: Pick<TillDeps, 'cashRegisters'>,
  businessUnitId: BusinessUnitId,
  tillRegisterId: TillRegisterId,
  options: { linkedAccount: 'required' | 'not_needed' },
): Promise<Result<UsableRegister, RegisterError>> {
  const tillRegister = await findTillRegisterById(tx, businessUnitId, tillRegisterId);
  if (tillRegister === null) {
    return err({ kind: 'TillRegisterNotFound', tillRegisterId });
  }
  const notUsable = (reason: TillRegisterNotUsableReason) =>
    err<RegisterError>({ kind: 'TillRegisterNotUsable', tillRegisterId, reason });
  if (!tillRegister.isActive) return notUsable('till_register_inactive');

  const cashRegister = await deps.cashRegisters.findCashRegister(tx, tillRegister.cashRegisterId);
  if (cashRegister === null) {
    // till_registers_cash_register_in_legal_entity_fk says it exists.
    throw new Error(`till: cash register of till register ${tillRegisterId} is missing`);
  }
  if (!cashRegister.isActive) return notUsable('cash_register_inactive');
  if (!cashRegister.premisesIsActive) return notUsable('premises_inactive');
  if (options.linkedAccount === 'required' && cashRegister.linkedAccountId === null) {
    return notUsable('no_linked_account');
  }
  return ok({ tillRegister, cashRegister });
}

// ---------------------------------------------------------------------------
// In which shift.
// ---------------------------------------------------------------------------

/**
 * The open shift of the register a receipt is about to be issued from
 * (docs/modules/till.md, "TillShift"). Without one there is no sale and
 * no cancellation: every receipt belongs to a shift, so that the cash
 * counted when the shift is closed can be compared with what its
 * receipts say.
 *
 * **The caller holds the register's numbering lock.** Closing a shift
 * takes the same lock, so a shift found open here stays open until this
 * transaction ends.
 */
export async function requireOpenShift(
  tx: TenantTx,
  tillRegister: TillRegister,
): Promise<Result<TillShift, NoOpenShiftError>> {
  const shift = await findOpenTillShift(tx, tillRegister.id);
  if (shift === null) {
    return err({ kind: 'NoOpenShift', tillRegisterId: tillRegister.id });
  }
  return ok(shift);
}

// ---------------------------------------------------------------------------
// When, and which number.
// ---------------------------------------------------------------------------

export type NumberedMoment = {
  /** The real moment of issue, from the server's clock. */
  readonly issuedAt: Date;
  /** The unit's business day that moment falls in. */
  readonly businessDate: Date;
  /** The calendar year of that moment in the unit's time zone. */
  readonly numberYear: number;
  readonly number: number;
};

/**
 * The time and the number of the receipt that is about to be issued.
 *
 * **The caller holds the register's numbering lock**
 * (`lockReceiptNumbering`). The clock is read here, under that lock, so
 * that on one register a higher number never carries an earlier time,
 * and so that the year a number belongs to is the year of the moment
 * the number is taken.
 *
 * The number is one more than the register's last in that year, or the
 * year's first number where one was set, or 1. It is only read: it is
 * used when the receipt row is inserted in the same transaction, and a
 * transaction that ends without that row has used no number.
 */
export async function takeNextNumber(
  tx: TenantTx,
  deps: Pick<TillDeps, 'clock'>,
  unit: BusinessUnitSummary,
  tillRegister: TillRegister,
): Promise<NumberedMoment> {
  const issuedAt = deps.clock();
  const businessDate = businessDateOf(issuedAt, unit.timeZone, unit.businessDayStartHour);
  const numberYear = localCalendarDateOf(issuedAt, unit.timeZone).getUTCFullYear();

  const lastNumber = await findLastReceiptNumber(tx, tillRegister.cashRegisterId, numberYear);
  const number =
    lastNumber !== null
      ? lastNumber + 1
      : ((await findRegisterYear(tx, tillRegister.id, numberYear))?.firstNumber ?? 1);

  return { issuedAt, businessDate, numberYear, number };
}

// ---------------------------------------------------------------------------
// Racing copies of one request.
// ---------------------------------------------------------------------------

/**
 * Run the transactional part of a request, and once more if it met a
 * unique index that stops a racing copy of the same request (`isRace`).
 *
 * In that case the transaction was rolled back whole and the other
 * copy's work is committed. The second run starts from the top, and its
 * own checks (the repeat check, "already cancelled", "already
 * reversed") now find what the winner stored and answer accordingly.
 */
export async function withRaceRetry<T>(
  db: Database,
  inTx: (tx: TenantTx) => Promise<T>,
  isRace: (e: unknown) => boolean,
): Promise<T> {
  try {
    return await withTenantTx(db, inTx);
  } catch (e: unknown) {
    if (!isRace(e)) throw e;
    return withTenantTx(db, inTx);
  }
}

// ---------------------------------------------------------------------------
// Commit, then fiscalize.
// ---------------------------------------------------------------------------

/** What the transactional part of issuing hands back. */
export type IssuedInTx = { details: ReceiptWithDetails; repeated: boolean };

/**
 * A receipt as `issueReceipt` and `cancelReceipt` hand it back.
 *
 * `repeated` is true when the receipt already existed for this client
 * request id; nothing was issued by this call.
 *
 * `fiscalizationFault` is set when the receipt was issued but the step
 * after it failed in a way the receipt could not even record (the
 * database went away between the two). The receipt stands and is
 * `pending`; the caller should log the fault.
 */
export type IssuedReceipt = ReceiptWithDetails & {
  readonly repeated: boolean;
  readonly fiscalizationFault: { readonly error: unknown } | null;
};

/**
 * Run the transactional part of issuing a receipt, then fiscalize what
 * it issued, after the commit and outside it (ADR 0022, decision 6).
 *
 * A racing copy of the request (the same client request id, or a
 * second cancellation of the same receipt) is handled by
 * `withRaceRetry`.
 *
 * Whatever happens at fiscalization, the answer is `ok` with the
 * receipt as it then is.
 */
export async function commitThenFiscalize<E>(
  db: Database,
  deps: Pick<TillDeps, 'clock' | 'legalEntities' | 'fiscalization'>,
  businessUnitId: BusinessUnitId,
  issueInTx: (tx: TenantTx) => Promise<Result<IssuedInTx, E>>,
): Promise<Result<IssuedReceipt, E>> {
  const outcome = await withRaceRetry(db, issueInTx, isReceiptRaceViolation);
  if (!isOk(outcome)) return err(outcome.error);

  const { details, repeated } = outcome.value;
  if (repeated) {
    return ok({ ...details, repeated: true, fiscalizationFault: null });
  }

  try {
    const fiscalized = await fiscalizeReceipt(db, deps, businessUnitId, details.receipt.id);
    if (!isOk(fiscalized)) {
      throw new Error(`till: receipt ${details.receipt.id} not found after its commit`);
    }
    return ok({ ...fiscalized.value, repeated: false, fiscalizationFault: null });
  } catch (e: unknown) {
    return ok({ ...details, repeated: false, fiscalizationFault: { error: e } });
  }
}
