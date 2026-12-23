import {
  type AccountId,
  type BusinessUnitId,
  type Money,
  type ReceiptId,
  type Result,
  type RoomReservationId,
  type StayChargeId,
  type TaxClassId,
  err,
  getCurrentTenantContext,
  isOk,
  isPositive,
  isValidUuid,
  localCalendarDateOf,
  money,
  negate,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import type { BusinessUnitSummary } from '@bi/org-api';
import type { BillSettings } from '../domain/bill-settings.js';
import {
  type BillNumber,
  type BillPart,
  type BillRates,
  type GuestBill,
  type GuestBillInput,
  type PricedBillLine,
  buildGuestBill,
  isMovable,
  pricedBillLines,
} from '../domain/guest-bill.js';
import { sumOf } from '../domain/money-sum.js';
import type { Reservation, ReservationStatus } from '../domain/reservation.js';
import { type LeftUnpaid, leftUnpaidOf, metadataWithLeftUnpaid } from '../domain/reservation.js';
import { CHARGE_DEPARTMENTS, type ChargeDepartment } from '../domain/stay-charge.js';
import { type StayInvoice, isStanding } from '../domain/stay-invoice.js';
import {
  findBillSettings,
  findStayChargeByClientRequestId,
  insertStayCharge,
  isStayChargeRequestRaceViolation,
  listSecondBillKeys,
  listStayCharges,
  listStayInvoices,
  writeBillOfLine,
  writeBillSettings,
} from '../infrastructure/repositories/bill-repository.js';
import {
  type ReservationDetails,
  findReservationDetails,
  listStaysLeftUnpaid,
  lockReservationById,
  writeReservationMetadata,
} from '../infrastructure/repositories/reservation-repository.js';
import { listStandingGuests } from '../infrastructure/repositories/stay-guest-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import type { ReservationNotFoundError } from './change-reservation.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/**
 * The guest's bill: reading it, adding and taking off a charge, moving
 * lines to a second bill, and the venue's settings it is worked out
 * from (docs/modules/accommodation.md, "The guest's bill"; ADR 0025).
 *
 * Nothing here issues an invoice. Paying a bill is `payStayBill`, which
 * has the till issue it.
 */

/**
 * The venue cannot show a bill: it has no bill settings
 * (`no_settings`), or they are in another currency than the stay's
 * price (`other_currency`).
 */
export type BillNotSetUpError = {
  kind: 'BillNotSetUp';
  businessUnitId: BusinessUnitId;
  reason: 'no_settings' | 'other_currency';
};

/** A stay's bill with the reservation it belongs to. */
export type GuestBillOfStay = {
  readonly reservation: ReservationDetails;
  /** The venue's own calendar date the bill was worked out for. */
  readonly today: Date;
  readonly bill: GuestBill;
  /**
   * The **standing** invoices of its bills: the receipts of the till it
   * was paid with, one per bill at most. Bill A before bill B.
   */
  readonly invoices: readonly StayInvoice[];
  /** Invoices of the stay that were cancelled, oldest first within a bill. Each bill they paid is open again, or paid anew. */
  readonly cancelledInvoices: readonly StayInvoice[];
  /** The departments a charge can be added under at this venue: those with a tax class. */
  readonly chargeableDepartments: readonly ChargeDepartment[];
};

/**
 * The bills of a stay that have something on them and no invoice: what
 * is still to be paid. A bill with nothing on it is settled as it is.
 */
export function unpaidBills(stay: Pick<GuestBillOfStay, 'bill' | 'invoices'>): BillPart[] {
  return stay.bill.bills.filter(
    (part) =>
      isPositive(part.total) && !stay.invoices.some((invoice) => invoice.bill === part.bill),
  );
}

/** A stay's bill with what an invoice is made from. */
export type LoadedBill = {
  readonly stay: GuestBillOfStay;
  readonly lines: readonly PricedBillLine[];
  readonly settings: BillSettings;
};

/**
 * Work the bill of one stay out, inside the caller's transaction.
 *
 * `asCheckedOutOn` asks for the bill as it will be if the guest, who is
 * still in the house, is checked out on that date: the nights are then
 * the nights stayed. It is what a payment and a check-out look at
 * before they write.
 */
export async function loadBill(
  tx: TenantTx,
  deps: Pick<AccommodationDeps, 'clock' | 'taxClasses'>,
  unit: BusinessUnitSummary,
  details: ReservationDetails,
  options: { asCheckedOutOn?: Date } = {},
): Promise<Result<LoadedBill, BillNotSetUpError>> {
  const reservation =
    options.asCheckedOutOn === undefined
      ? details.reservation
      : { ...details.reservation, status: 'checked-out' as const };
  const settings = await findBillSettings(tx, unit.id);
  if (settings === null) {
    return err({ kind: 'BillNotSetUp', businessUnitId: unit.id, reason: 'no_settings' });
  }
  if (settings.touristTaxSummer.currency !== reservation.rate.currency) {
    return err({ kind: 'BillNotSetUp', businessUnitId: unit.id, reason: 'other_currency' });
  }

  const charges = await listStayCharges(tx, unit.id, reservation.id);
  const rates = new Map<TaxClassId, BillRates>();
  for (const id of new Set([settings.roomTaxClassId, ...charges.map((c) => c.taxClassId)])) {
    const taxClass = await deps.taxClasses.findTaxClass(tx, id);
    // Foreign keys say it exists. An inactive class still has its rates.
    if (taxClass === null) throw new Error(`guest bill: tax class ${id} cannot be read`);
    rates.set(id, taxClass);
  }

  const today = localCalendarDateOf(deps.clock(), unit.timeZone);
  const input: GuestBillInput = {
    reservation,
    today,
    checkedOutOn:
      options.asCheckedOutOn ??
      (reservation.checkedOutAt === null
        ? null
        : localCalendarDateOf(reservation.checkedOutAt, unit.timeZone)),
    settings,
    charges,
    onSecondBill: await listSecondBillKeys(tx, reservation.id),
    // The tourist tax is worked out per person from the guests entered (ADR 0027).
    guests: await listStandingGuests(tx, reservation.id),
  };
  const invoices = await listStayInvoices(tx, unit.id, reservation.id);
  return ok({
    stay: {
      reservation: details,
      today,
      bill: buildGuestBill({ ...input, rates }),
      invoices: invoices.filter(isStanding),
      cancelledInvoices: invoices.filter((invoice) => !isStanding(invoice)),
      chargeableDepartments: CHARGE_DEPARTMENTS.filter(
        (department) => settings.departmentTaxClasses[department] !== null,
      ),
    },
    lines: pricedBillLines(input),
    settings,
  });
}

async function billOfStay(
  tx: TenantTx,
  deps: AccommodationDeps,
  unit: BusinessUnitSummary,
  details: ReservationDetails,
): Promise<Result<GuestBillOfStay, BillNotSetUpError>> {
  const loaded = await loadBill(tx, deps, unit, details);
  return isOk(loaded) ? ok(loaded.value.stay) : err(loaded.error);
}

export type ReadGuestBillError =
  | { kind: 'BusinessUnitNotFound'; businessUnitId: BusinessUnitId }
  | ReservationNotFoundError
  | BillNotSetUpError;

/**
 * The bill of a stay, worked out now: its room nights and tourist tax
 * from the reservation and the venue's settings, and the charges added
 * by hand. Any reservation has one; before check-in it is empty.
 * Stores nothing.
 *
 * `leavingNow` asks what a guest in the house would pay if they left
 * now: the nights stayed, without tonight. It is what `payStayBill`
 * takes, so it is what check-out shows. For any other stay it changes
 * nothing.
 */
export async function readGuestBill(
  tx: TenantTx,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
  reservationId: RoomReservationId,
  options: { leavingNow?: boolean } = {},
): Promise<Result<GuestBillOfStay, ReadGuestBillError>> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return err({ kind: 'BusinessUnitNotFound', businessUnitId });
  const details = await findReservationDetails(tx, businessUnitId, reservationId);
  if (details === null) return err({ kind: 'ReservationNotFound', id: reservationId });
  if (options.leavingNow && details.reservation.status === 'in-house') {
    const today = localCalendarDateOf(deps.clock(), unit.timeZone);
    const loaded = await loadBill(tx, deps, unit, details, { asCheckedOutOn: today });
    return isOk(loaded) ? ok(loaded.value.stay) : err(loaded.error);
  }
  return billOfStay(tx, deps, unit, details);
}

/** What every write to a bill starts with: an active venue and the reservation's row, locked. */
async function openBill(
  tx: TenantTx,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
  reservationId: RoomReservationId,
): Promise<
  Result<
    { unit: BusinessUnitSummary; details: ReservationDetails },
    BusinessUnitGateError | ReservationNotFoundError
  >
> {
  const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
  if (!isOk(gate)) return err(gate.error);
  // Two writes to one stay's bill happen in turn.
  const locked = await lockReservationById(tx, businessUnitId, reservationId);
  if (locked === null) return err({ kind: 'ReservationNotFound', id: reservationId });
  const details = await findReservationDetails(tx, businessUnitId, reservationId);
  if (details === null) throw new Error(`reservation ${reservationId} disappeared mid-transaction`);
  return ok({ unit: gate.value, details });
}

/**
 * Write a charge onto one of a stay's bills. **The caller holds the
 * reservation's row** and has checked that the bill has no standing
 * invoice. A charge on a stay that has ended marks it as unpaid, so
 * that it is listed until that bill is invoiced.
 */
export async function putChargeOnBill(
  tx: TenantTx,
  deps: Pick<AccommodationDeps, 'clock'>,
  unit: BusinessUnitSummary,
  reservation: Reservation,
  charge: {
    department: ChargeDepartment;
    description: string;
    taxClassId: TaxClassId;
    amount: Money;
    bill: BillNumber;
    clientRequestId: string;
  },
): Promise<void> {
  const ctx = getCurrentTenantContext();
  const { bill, ...what } = charge;
  const written = await insertStayCharge(tx, {
    ...what,
    tenantId: ctx.tenantId,
    businessUnitId: unit.id,
    reservationId: reservation.id,
    chargedOn: localCalendarDateOf(deps.clock(), unit.timeZone),
    removesChargeId: null,
    reason: null,
    createdBy: ctx.userId,
  });
  if (bill === 2) {
    await writeBillOfLine(tx, {
      tenantId: ctx.tenantId,
      businessUnitId: unit.id,
      reservationId: reservation.id,
      lineKey: `charge:${written.id.toLowerCase()}`,
      bill: 2,
    });
  }
  if (reservation.status !== 'checked-out') return;
  // Read again: an earlier charge of the same transaction may have marked it.
  const current = await lockReservationById(tx, unit.id, reservation.id);
  if (current === null || leftUnpaidOf(current.metadata) !== null) return;
  await writeReservationMetadata(
    tx,
    reservation.id,
    metadataWithLeftUnpaid(current.metadata, {
      at: deps.clock().toISOString(),
      by: ctx.userId,
      reason: null,
      cancelledInvoice: null,
    }),
  );
}

/**
 * Why a charge was not added.
 *
 *   - `ChargeNotAllowed`: a charge is added while the guest is in the
 *     house or after the stay has ended, never before it or for a stay
 *     that never was. `status` is the one the reservation has.
 *   - `BillAlreadyInvoiced`: the bill it would go on has a standing
 *     invoice. After check-out a late charge goes on the other bill.
 *   - `DepartmentNotSetUp`: the venue's settings give the department no
 *     tax class, so nothing can be charged under it.
 *   - `InvalidAmount`: not more than zero.
 *   - `ClientRequestIdAlreadyUsed`: the id belongs to a charge of
 *     another stay, so this is not a repeat of that request.
 */
export type AddStayChargeError =
  | BusinessUnitGateError
  | ReservationNotFoundError
  | BillNotSetUpError
  | { kind: 'ChargeNotAllowed'; id: RoomReservationId; status: ReservationStatus }
  | { kind: 'DepartmentNotSetUp'; department: ChargeDepartment }
  | { kind: 'InvalidAmount' }
  | { kind: 'ClientRequestIdAlreadyUsed'; clientRequestId: string }
  | BillAlreadyInvoicedError;

/**
 * Add a charge to a stay's bill (docs/modules/accommodation.md,
 * "StayCharge"): a minibar, a laundry. `amount` is in minor units of
 * the bill's currency, **VAT included**; `description` must be trimmed
 * and within its limits. The charge takes the department's tax class
 * from the venue's settings and is dated with the venue's today.
 *
 * `bill: 2` puts it on the stay's second bill.
 *
 * A charge can also be added after check-out, onto a bill with no
 * standing invoice: what housekeeping finds in the minibar after the
 * guest has gone, or what a cancelled invoice left out (ADR 0025, "A
 * charge can be added after check-out"). The stay is then marked as
 * unpaid, so that it is listed until that bill is invoiced.
 *
 * Safe to repeat: a request with a `clientRequestId` the venue has
 * seen adds nothing and answers with the bill as it is and
 * `repeated: true`.
 *
 * Tenant context required.
 */
export async function addStayCharge(
  db: Database,
  deps: AccommodationDeps,
  input: {
    businessUnitId: BusinessUnitId;
    reservationId: RoomReservationId;
    department: ChargeDepartment;
    description: string;
    amount: bigint;
    bill?: BillNumber;
    clientRequestId: string;
  },
): Promise<Result<GuestBillOfStay & { repeated: boolean }, AddStayChargeError>> {
  if (!isValidUuid(input.clientRequestId)) {
    throw new Error('addStayCharge: clientRequestId must be a UUID');
  }
  const { businessUnitId, reservationId, clientRequestId } = input;
  type Outcome = Result<GuestBillOfStay & { repeated: boolean }, AddStayChargeError>;
  const inTx = async (tx: TenantTx): Promise<Outcome> => {
    const opened = await openBill(tx, deps, businessUnitId, reservationId);
    if (!isOk(opened)) return err(opened.error);
    const { unit, details } = opened.value;
    const withBill = async (repeated: boolean): Promise<Outcome> => {
      const bill = await billOfStay(tx, deps, unit, details);
      return isOk(bill) ? ok({ ...bill.value, repeated }) : err(bill.error);
    };

    // Under the reservation's row: a copy of this request either wrote before, or waits.
    const existing = await findStayChargeByClientRequestId(tx, businessUnitId, clientRequestId);
    if (existing !== null) {
      // The same id on another stay is not a repeat of this request.
      if (existing.reservationId !== reservationId) {
        return err({ kind: 'ClientRequestIdAlreadyUsed', clientRequestId });
      }
      return withBill(true);
    }

    const { reservation } = details;
    if (reservation.status !== 'in-house' && reservation.status !== 'checked-out') {
      return err({ kind: 'ChargeNotAllowed', id: reservationId, status: reservation.status });
    }
    const invoiced = (await listStayInvoices(tx, businessUnitId, reservationId)).find(
      (invoice) => isStanding(invoice) && invoice.bill === (input.bill ?? 1),
    );
    if (invoiced !== undefined) {
      return err({
        kind: 'BillAlreadyInvoiced',
        id: reservationId,
        bill: invoiced.bill,
        receiptId: invoiced.receiptId,
      });
    }
    const settings = await findBillSettings(tx, businessUnitId);
    if (settings === null) {
      return err({ kind: 'BillNotSetUp', businessUnitId, reason: 'no_settings' });
    }
    const taxClassId = settings.departmentTaxClasses[input.department];
    if (taxClassId === null) {
      return err({ kind: 'DepartmentNotSetUp', department: input.department });
    }
    if (input.amount <= 0n) return err({ kind: 'InvalidAmount' });

    await putChargeOnBill(tx, deps, unit, reservation, {
      department: input.department,
      description: input.description,
      taxClassId,
      amount: money(input.amount, reservation.rate.currency),
      bill: input.bill ?? 1,
      clientRequestId,
    });
    return withBill(false);
  };

  try {
    return await withTenantTx(db, inTx);
  } catch (e: unknown) {
    // A racing copy of this request got there first; it is committed and the repeat check finds it.
    if (!isStayChargeRequestRaceViolation(e)) throw e;
    return withTenantTx(db, inTx);
  }
}

/** A bill of the stay has been paid: nothing on it changes, and nothing moves to or from it. */
export type BillAlreadyInvoicedError = {
  kind: 'BillAlreadyInvoiced';
  id: RoomReservationId;
  bill: BillNumber;
  receiptId: ReceiptId;
};

/**
 * Why a charge was not taken off.
 *
 *   - `StayChargeNotFound`: no such charge on this stay's bill.
 *   - `NotACharge`: it is itself the line that took a charge off.
 *   - `ChargeAlreadyRemoved`: a charge is taken off once.
 *   - `ChargeNotAllowed`: only while the guest is in the house or after
 *     check-out.
 *   - `BillAlreadyInvoiced`: the bill the charge is on has been paid.
 *     An invoiced bill does not move; the invoice would have to be
 *     cancelled first.
 */
export type RemoveStayChargeError =
  | BusinessUnitGateError
  | ReservationNotFoundError
  | BillNotSetUpError
  | { kind: 'StayChargeNotFound'; id: StayChargeId }
  | { kind: 'NotACharge'; id: StayChargeId }
  | { kind: 'ChargeAlreadyRemoved'; id: StayChargeId }
  | { kind: 'ChargeNotAllowed'; id: RoomReservationId; status: ReservationStatus }
  | BillAlreadyInvoicedError;

/**
 * Take a charge off a stay's bill. **Nothing is deleted**: a second
 * line is written with the charge's amount negated and the reason, and
 * both stay on the bill. `reason` must be trimmed, 1 to
 * `STAY_CHARGE_REASON_MAX_LENGTH` characters.
 *
 * Tenant context required.
 */
export async function removeStayCharge(
  db: Database,
  deps: AccommodationDeps,
  input: {
    businessUnitId: BusinessUnitId;
    reservationId: RoomReservationId;
    chargeId: StayChargeId;
    reason: string;
  },
): Promise<Result<GuestBillOfStay, RemoveStayChargeError>> {
  const { businessUnitId, reservationId, chargeId } = input;
  type Outcome = Result<GuestBillOfStay, RemoveStayChargeError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();
    const opened = await openBill(tx, deps, businessUnitId, reservationId);
    if (!isOk(opened)) return err(opened.error);
    const { unit, details } = opened.value;

    const { status } = details.reservation;
    if (status !== 'in-house' && status !== 'checked-out') {
      return err({ kind: 'ChargeNotAllowed', id: reservationId, status });
    }
    const charges = await listStayCharges(tx, businessUnitId, reservationId);
    const charge = charges.find((c) => c.id === chargeId);
    if (charge === undefined) return err({ kind: 'StayChargeNotFound', id: chargeId });
    if (charge.removesChargeId !== null) return err({ kind: 'NotACharge', id: chargeId });
    if (charges.some((c) => c.removesChargeId === chargeId)) {
      return err({ kind: 'ChargeAlreadyRemoved', id: chargeId });
    }
    const onSecond = await listSecondBillKeys(tx, reservationId);
    const billOfCharge: BillNumber = onSecond.has(`charge:${chargeId.toLowerCase()}`) ? 2 : 1;
    const invoiced = (await listStayInvoices(tx, businessUnitId, reservationId)).find(
      (invoice) => isStanding(invoice) && invoice.bill === billOfCharge,
    );
    if (invoiced !== undefined) {
      return err({
        kind: 'BillAlreadyInvoiced',
        id: reservationId,
        bill: billOfCharge,
        receiptId: invoiced.receiptId,
      });
    }

    await insertStayCharge(tx, {
      tenantId: ctx.tenantId,
      businessUnitId,
      reservationId,
      department: charge.department,
      description: charge.description,
      taxClassId: charge.taxClassId,
      amount: negate(charge.amount),
      chargedOn: localCalendarDateOf(deps.clock(), unit.timeZone),
      removesChargeId: chargeId,
      reason: input.reason,
      clientRequestId: null,
      createdBy: ctx.userId,
    });
    return billOfStay(tx, deps, unit, details);
  });
}

/**
 * Why lines were not moved.
 *
 *   - `BillLinesNotMovable`: the reservation is cancelled or a no-show.
 *   - `UnknownBillLine`: `key` names no line of this bill that can be
 *     moved. A removal cannot: it goes with its charge.
 *   - `BillAlreadyInvoiced`: a line would leave a bill that has been
 *     paid, or join one.
 */
export type MoveBillLinesError =
  | BusinessUnitGateError
  | ReservationNotFoundError
  | BillNotSetUpError
  | { kind: 'BillLinesNotMovable'; id: RoomReservationId; status: ReservationStatus }
  | { kind: 'UnknownBillLine'; key: string }
  | BillAlreadyInvoicedError;

/**
 * Move lines of a stay's bill to its second bill, or back to the first
 * (docs/modules/accommodation.md, "Two bills"). `lines` are line keys
 * as the bill gives them. All of them are moved, or none.
 *
 * Tenant context required.
 */
export async function moveBillLines(
  db: Database,
  deps: AccommodationDeps,
  input: {
    businessUnitId: BusinessUnitId;
    reservationId: RoomReservationId;
    lines: readonly string[];
    bill: BillNumber;
  },
): Promise<Result<GuestBillOfStay, MoveBillLinesError>> {
  const { businessUnitId, reservationId } = input;
  type Outcome = Result<GuestBillOfStay, MoveBillLinesError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();
    const opened = await openBill(tx, deps, businessUnitId, reservationId);
    if (!isOk(opened)) return err(opened.error);
    const { unit, details } = opened.value;

    const { status } = details.reservation;
    if (status === 'cancelled' || status === 'no-show') {
      return err({ kind: 'BillLinesNotMovable', id: reservationId, status });
    }
    const current = await billOfStay(tx, deps, unit, details);
    if (!isOk(current)) return err(current.error);
    const movable = new Set(current.value.bill.lines.filter(isMovable).map((line) => line.key));
    const unknown = input.lines.find((key) => !movable.has(key));
    if (unknown !== undefined) return err({ kind: 'UnknownBillLine', key: unknown });
    // Nothing leaves a bill that has been paid, and nothing joins one.
    const from = new Set(
      current.value.bill.lines.filter((line) => input.lines.includes(line.key)).map((l) => l.bill),
    );
    const touched = current.value.invoices.find(
      (invoice) =>
        (from.has(invoice.bill) && invoice.bill !== input.bill) ||
        (invoice.bill === input.bill && [...from].some((bill) => bill !== input.bill)),
    );
    if (touched !== undefined) {
      return err({
        kind: 'BillAlreadyInvoiced',
        id: reservationId,
        bill: touched.bill,
        receiptId: touched.receiptId,
      });
    }

    for (const lineKey of new Set(input.lines)) {
      await writeBillOfLine(tx, {
        tenantId: ctx.tenantId,
        businessUnitId,
        reservationId,
        lineKey,
        bill: input.bill,
      });
    }
    return billOfStay(tx, deps, unit, details);
  });
}

// ---------------------------------------------------------------------------
// The venue's settings.
// ---------------------------------------------------------------------------

/** A venue's bill settings, or `null` when none were ever set. */
export const getBillSettings = findBillSettings;

/**
 *   - `TaxClassNotFound`: no such tax class in the venue's legal entity.
 *   - `TaxClassInactive`: a deactivated class cannot be chosen.
 *   - `InvalidTouristTax`: an amount below zero, or the two amounts in
 *     different currencies.
 *   - `TouristTaxAccountNotUsable`: the account the tourist tax is owed
 *     to must be an active, postable liability account of the venue's
 *     legal entity. The tax is collected for the tourist board: in a
 *     revenue account it would show as the hotel's own takings.
 */
export type SetBillSettingsError =
  | BusinessUnitGateError
  | { kind: 'TaxClassNotFound'; id: TaxClassId }
  | { kind: 'TaxClassInactive'; id: TaxClassId }
  | { kind: 'InvalidTouristTax' }
  | {
      kind: 'TouristTaxAccountNotUsable';
      id: AccountId;
      reason: 'not_found' | 'inactive' | 'not_postable' | 'not_a_liability';
    };

/**
 * Create a venue's bill settings or replace them whole
 * (docs/modules/accommodation.md, "BillSettings"). A department left
 * out of `departmentTaxClasses` gets none and cannot be charged.
 *
 * Replacing them moves no charge that is already on a bill: a charge
 * keeps the tax class it was added with.
 *
 * Tenant context required.
 */
export async function setBillSettings(
  db: Database,
  deps: AccommodationDeps,
  input: {
    businessUnitId: BusinessUnitId;
    roomTaxClassId: TaxClassId;
    departmentTaxClasses?: Partial<Record<ChargeDepartment, TaxClassId | null>>;
    /** Per person per night, for nights from 1 April to 30 September. Zero: not charged. */
    touristTaxSummer: Money;
    /** Per person per night, for the rest of the year. */
    touristTaxWinter: Money;
    /** Where the tourist tax is owed to. Left out: none, and a bill with tourist tax cannot be invoiced. */
    touristTaxAccountId?: AccountId | null;
    metadata?: Record<string, unknown>;
  },
): Promise<Result<BillSettings, SetBillSettingsError>> {
  const { businessUnitId, touristTaxSummer, touristTaxWinter } = input;
  return withTenantTx(db, async (tx): Promise<Result<BillSettings, SetBillSettingsError>> => {
    const ctx = getCurrentTenantContext();
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);
    const unit = gate.value;

    if (
      touristTaxSummer.currency !== touristTaxWinter.currency ||
      touristTaxSummer.amount < 0n ||
      touristTaxWinter.amount < 0n
    ) {
      return err({ kind: 'InvalidTouristTax' });
    }
    const departmentTaxClasses: Record<ChargeDepartment, TaxClassId | null> = {
      minibar: input.departmentTaxClasses?.minibar ?? null,
      restaurant: input.departmentTaxClasses?.restaurant ?? null,
      bar: input.departmentTaxClasses?.bar ?? null,
      laundry: input.departmentTaxClasses?.laundry ?? null,
      other: input.departmentTaxClasses?.other ?? null,
    };
    const chosen = [input.roomTaxClassId, ...Object.values(departmentTaxClasses)];
    for (const id of new Set(chosen.filter((value): value is TaxClassId => value !== null))) {
      const taxClass = await deps.taxClasses.findTaxClass(tx, id);
      if (taxClass === null || taxClass.legalEntityId !== unit.legalEntityId) {
        return err({ kind: 'TaxClassNotFound', id });
      }
      if (!taxClass.isActive) return err({ kind: 'TaxClassInactive', id });
    }
    const touristTaxAccountId = input.touristTaxAccountId ?? null;
    if (touristTaxAccountId !== null) {
      const account = await deps.accounts.findAccount(tx, touristTaxAccountId);
      const refuse = (reason: 'not_found' | 'inactive' | 'not_postable' | 'not_a_liability') =>
        err({ kind: 'TouristTaxAccountNotUsable' as const, id: touristTaxAccountId, reason });
      if (account === null || account.legalEntityId !== unit.legalEntityId) {
        return refuse('not_found');
      }
      if (!account.isActive) return refuse('inactive');
      if (!account.isPostable) return refuse('not_postable');
      if (account.accountType !== 'liability') return refuse('not_a_liability');
    }

    return ok(
      await writeBillSettings(tx, {
        tenantId: ctx.tenantId,
        businessUnitId,
        legalEntityId: unit.legalEntityId,
        roomTaxClassId: input.roomTaxClassId,
        departmentTaxClasses,
        touristTaxSummer,
        touristTaxWinter,
        touristTaxAccountId,
        metadata: input.metadata ?? {},
      }),
    );
  });
}

// ---------------------------------------------------------------------------
// Stays that ended with something still to invoice.
// ---------------------------------------------------------------------------

/** A stay that has ended and has a bill with something on it and no invoice. */
export type UnpaidStay = {
  readonly reservation: ReservationDetails;
  /** What its unpaid bills come to. */
  readonly owed: Money;
  /** The bills still to pay: 1 is A, 2 is B. */
  readonly bills: readonly BillNumber[];
  /** When the guest left, by whom, and what the reception said if they left without paying at all. */
  readonly left: LeftUnpaid;
};

/**
 * The stays of a venue that ended with something still to invoice
 * (docs/modules/accommodation.md, "Checking out with a bill"), the one
 * that left first at the top. So that a company's stay, or a guest who
 * left without paying, is not forgotten.
 *
 * A stay is marked when it ends with something unpaid; whether it still
 * has is worked out here, because a charge can be taken off afterwards.
 * An empty list when the venue has no bill settings: it has no bills.
 */
export async function readUnpaidStays(
  tx: TenantTx,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
): Promise<UnpaidStay[]> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return [];
  const unpaid: UnpaidStay[] = [];
  for (const details of await listStaysLeftUnpaid(tx, businessUnitId)) {
    const left = leftUnpaidOf(details.reservation.metadata);
    const bill = await billOfStay(tx, deps, unit, details);
    if (left === null || !isOk(bill)) continue;
    const bills = unpaidBills(bill.value);
    const first = bills[0];
    if (first === undefined) continue;
    unpaid.push({
      reservation: details,
      owed: sumOf(
        first.total.currency,
        bills.map((part) => part.total),
      ),
      bills: bills.map((part) => part.bill),
      left,
    });
  }
  return unpaid;
}
