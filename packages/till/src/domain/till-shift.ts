import {
  type BasisPoints,
  type BusinessUnitId,
  type Money,
  type StaffMemberId,
  type TillRegisterId,
  type TillShiftId,
  isOk,
  money,
  parseCurrency,
  sub,
} from '@bi/core';
import type { tillShifts } from '../infrastructure/db/tables/till-shifts.js';
import type { CashMovementKind } from './cash-movement.js';
import type { PaymentMethod } from './receipt.js';

/**
 * Longest note a closing may carry. Paired with the DB CHECK
 * `till_shifts_closing_note_check` in migration 0002 (ADR 0012).
 */
export const TILL_SHIFT_NOTE_MAX_LENGTH = 500;

/**
 * The most cash a float or a count may state, in minor units: far more
 * than any drawer holds, and small enough to travel as a JSON number.
 * Not a business rule; a bound on input.
 */
export const TILL_SHIFT_CASH_MAX = 1_000_000_000_00n;

export const TILL_SHIFT_STATUSES = ['open', 'closed'] as const;
export type TillShiftStatus = (typeof TILL_SHIFT_STATUSES)[number];

/** Who opened or closed a shift, as it is shown on a report: the name is a copy. */
export type TillShiftActor = {
  readonly staffMemberId: StaffMemberId;
  readonly name: string;
};

/**
 * How a shift was closed. `expectedCash` is what should have been in
 * the drawer (the float, plus cash sales, minus cash cancellations),
 * worked out at that moment; `countedCash` is what was counted;
 * `difference` is counted minus expected, so a negative difference is
 * cash that is missing. A note is there whenever the difference is not
 * zero.
 */
export type TillShiftClosing = {
  readonly at: Date;
  readonly by: TillShiftActor;
  readonly expectedCash: Money;
  readonly countedCash: Money;
  readonly difference: Money;
  readonly note: string | null;
};

/**
 * Domain shape of a TillShift row: from counting the cash in a
 * register's drawer in, to counting it out. See docs/modules/till.md,
 * "TillShift".
 *
 * Not a shift of the staff rota. This is about a drawer, and it belongs
 * to a register: everyone who sells from the register while it is open
 * is on its receipts.
 *
 * `closing` is null while the shift is open. Once set, nothing about
 * the shift changes again.
 */
export type TillShift = {
  readonly id: TillShiftId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly tillRegisterId: TillRegisterId;
  readonly status: TillShiftStatus;
  readonly openedAt: Date;
  readonly openedBy: TillShiftActor;
  /** The cash in the drawer when the shift was opened. */
  readonly openingFloat: Money;
  readonly closing: TillShiftClosing | null;
  readonly createdAt: Date;
};

/**
 * What a shift's receipts and cash movements add up to. For an open
 * shift these are the figures so far; for a closed one they never
 * change, because its receipts and movements cannot and none can join
 * it.
 *
 * Every amount counts a cancellation with its negative sign, so
 * `total` is what was actually taken. `saleCount` and
 * `cancellationCount` are counts of receipts.
 */
export type TillShiftTotals = {
  readonly saleCount: number;
  readonly cancellationCount: number;
  readonly total: Money;
  readonly totalNet: Money;
  readonly totalVat: Money;
  readonly totalConsumptionTax: Money;
  /** One entry per payment method, also when nothing was paid that way. */
  readonly byPaymentMethod: ReadonlyArray<{
    readonly paymentMethod: PaymentMethod;
    readonly total: Money;
  }>;
  /** One entry per pair of rates that occurs, lowest VAT rate first. */
  readonly taxes: ReadonlyArray<{
    readonly vatRateBp: BasisPoints;
    readonly consumptionTaxRateBp: BasisPoints;
    readonly gross: Money;
    readonly net: Money;
    readonly vat: Money;
    readonly consumptionTax: Money;
  }>;
  /** Everyone who issued a receipt in the shift, by name. */
  readonly byStaffMember: ReadonlyArray<{
    readonly staffMemberId: StaffMemberId;
    readonly name: string;
    readonly saleCount: number;
    readonly cancellationCount: number;
    readonly total: Money;
  }>;
  /**
   * One entry per kind of cash movement, also when there was none.
   * `count` is the movements that stand (a reversed one is not
   * counted); `total` is what they add up to, always zero or more.
   */
  readonly cashMovements: ReadonlyArray<{
    readonly kind: CashMovementKind;
    readonly count: number;
    readonly total: Money;
  }>;
  /**
   * What should be in the drawer now: the float, plus what was taken in
   * cash, plus cash brought in from the safe, minus cash taken to the
   * safe, minus cash paid out.
   */
  readonly expectedCash: Money;
};

/** A shift with what its receipts and cash movements add up to: the report of a shift. */
export type TillShiftWithTotals = {
  readonly shift: TillShift;
  readonly totals: TillShiftTotals;
};

/**
 * Row to domain mapper. The currency column is guarded by a DB CHECK
 * and the closing columns move together under another, so a row that
 * breaks either is a broken invariant: throw.
 */
export function rowToTillShift(row: typeof tillShifts.$inferSelect): TillShift {
  const parsed = parseCurrency(row.currency);
  if (!isOk(parsed)) {
    throw new Error(`till_shifts.currency: invalid currency ${row.currency} on ${row.id}`);
  }
  const currency = parsed.value;

  let closing: TillShiftClosing | null = null;
  if (row.closedAt !== null) {
    if (
      row.closedByStaffMemberId === null ||
      row.closedByName === null ||
      row.expectedCash === null ||
      row.countedCash === null
    ) {
      throw new Error(`till_shifts: shift ${row.id} is closed but its closing is incomplete`);
    }
    const expectedCash = money(row.expectedCash, currency);
    const countedCash = money(row.countedCash, currency);
    const difference = sub(countedCash, expectedCash);
    if (!isOk(difference)) {
      throw new Error(`till_shifts: shift ${row.id} mixes currencies`);
    }
    closing = {
      at: row.closedAt,
      by: { staffMemberId: row.closedByStaffMemberId, name: row.closedByName },
      expectedCash,
      countedCash,
      difference: difference.value,
      note: row.closingNote,
    };
  }

  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    tillRegisterId: row.tillRegisterId,
    status: closing === null ? 'open' : 'closed',
    openedAt: row.openedAt,
    openedBy: { staffMemberId: row.openedByStaffMemberId, name: row.openedByName },
    openingFloat: money(row.openingFloat, currency),
    closing,
    createdAt: row.createdAt,
  };
}
