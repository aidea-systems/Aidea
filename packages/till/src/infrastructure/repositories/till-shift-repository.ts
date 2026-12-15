import {
  type BasisPoints,
  type BusinessUnitId,
  type Currency,
  type Money,
  type StaffMemberId,
  type TillRegisterId,
  type TillShiftId,
  add,
  isOk,
  money,
  multiply,
  parseBasisPoints,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, desc, eq, gte, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { CASH_MOVEMENT_DRAWER_SIGN, CASH_MOVEMENT_KINDS } from '../../domain/cash-movement.js';
import { sumOf } from '../../domain/money-sum.js';
import { PAYMENT_METHODS } from '../../domain/receipt.js';
import {
  type TillShift,
  type TillShiftStatus,
  type TillShiftTotals,
  rowToTillShift,
} from '../../domain/till-shift.js';
import { receiptTaxes } from '../db/tables/receipt-taxes.js';
import { receipts } from '../db/tables/receipts.js';
import { tillCashMovements } from '../db/tables/till-cash-movements.js';
import { tillShifts } from '../db/tables/till-shifts.js';

export const DEFAULT_SHIFT_LIST_LIMIT = 50;
export const MAX_SHIFT_LIST_LIMIT = 200;

// ---------------------------------------------------------------------------
// Writes. A shift is inserted when it is opened and updated once, to
// close it. The database refuses any other change (migration 0002).
// ---------------------------------------------------------------------------

export type TillShiftInsertData = {
  tenantId: string;
  businessUnitId: BusinessUnitId;
  tillRegisterId: TillRegisterId;
  currency: Currency;
  openedAt: Date;
  openedByStaffMemberId: StaffMemberId;
  openedByName: string;
  openingFloat: bigint;
};

/**
 * Insert an open shift; the database generates the id. Throws on
 * `till_shifts_one_open_per_register` when the register already has an
 * open shift, which the service checks for first, under the register's
 * numbering lock.
 */
export async function insertTillShift(tx: TenantTx, data: TillShiftInsertData): Promise<TillShift> {
  const inserted = await tx.insert(tillShifts).values(data).returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertTillShift: returning() yielded no row');
  }
  return rowToTillShift(row);
}

export type TillShiftClosingData = {
  closedAt: Date;
  closedByStaffMemberId: StaffMemberId;
  closedByName: string;
  expectedCash: bigint;
  countedCash: bigint;
  closingNote: string | null;
};

/**
 * Close an open shift. Touches only the closing columns, the only ones
 * the application roles may update. Returns the closed shift, or `null`
 * when the shift is not open any more (the service has already checked,
 * under the lock, so that is not expected).
 */
export async function closeTillShiftRow(
  tx: TenantTx,
  id: TillShiftId,
  data: TillShiftClosingData,
): Promise<TillShift | null> {
  const updated = await tx
    .update(tillShifts)
    .set(data)
    .where(and(eq(tillShifts.id, id), isNull(tillShifts.closedAt)))
    .returning();
  const row = updated[0];
  return row ? rowToTillShift(row) : null;
}

// ---------------------------------------------------------------------------
// Reads.
// ---------------------------------------------------------------------------

/**
 * The shift with this id **in this business unit**, open or closed. A
 * shift of another business unit is not found.
 */
export async function findTillShiftById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: TillShiftId,
): Promise<TillShift | null> {
  const rows = await tx
    .select()
    .from(tillShifts)
    .where(and(eq(tillShifts.id, id), eq(tillShifts.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToTillShift(row) : null;
}

/**
 * The open shift of a register, or `null` when it has none. The partial
 * unique index `till_shifts_one_open_per_register` means there is at
 * most one.
 *
 * To act on the answer (issue a receipt in the shift, open another,
 * close it), ask under the register's numbering lock.
 */
export async function findOpenTillShift(
  tx: TenantTx,
  tillRegisterId: TillRegisterId,
): Promise<TillShift | null> {
  const rows = await tx
    .select()
    .from(tillShifts)
    .where(and(eq(tillShifts.tillRegisterId, tillRegisterId), isNull(tillShifts.closedAt)))
    .limit(1);
  const row = rows[0];
  return row ? rowToTillShift(row) : null;
}

export type TillShiftListFilters = {
  tillRegisterId?: TillRegisterId;
  status?: TillShiftStatus;
};

export type TillShiftCursor = {
  /** ISO timestamp of the last shift's opening. */
  openedAt: string;
  id: TillShiftId;
};

export type TillShiftPage = {
  shifts: readonly TillShift[];
  nextCursor: TillShiftCursor | null;
};

/**
 * The shifts of one business unit, newest first, forward-paginated per
 * ADR 0014 on `(opened_at, id)` descending. Without their totals: those
 * come with one shift at a time.
 */
export async function listTillShifts(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  filters: TillShiftListFilters,
  cursor: TillShiftCursor | null,
  limit: number,
): Promise<TillShiftPage> {
  if (limit < 1 || limit > MAX_SHIFT_LIST_LIMIT) {
    throw new Error(`listTillShifts: limit must be in [1, ${MAX_SHIFT_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [eq(tillShifts.businessUnitId, businessUnitId)];
  if (filters.tillRegisterId !== undefined) {
    conditions.push(eq(tillShifts.tillRegisterId, filters.tillRegisterId));
  }
  if (filters.status === 'open') conditions.push(isNull(tillShifts.closedAt));
  if (filters.status === 'closed') conditions.push(isNotNull(tillShifts.closedAt));
  if (cursor !== null) {
    conditions.push(
      sql`(${tillShifts.openedAt}, ${tillShifts.id}) < (${cursor.openedAt}::timestamptz, ${cursor.id})`,
    );
  }

  const rows = await tx
    .select()
    .from(tillShifts)
    .where(and(...conditions))
    .orderBy(desc(tillShifts.openedAt), desc(tillShifts.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToTillShift);

  const last = hydrated[hydrated.length - 1];
  if (!hasMore || !last) {
    return { shifts: hydrated, nextCursor: null };
  }
  return { shifts: hydrated, nextCursor: { openedAt: last.openedAt.toISOString(), id: last.id } };
}

// ---------------------------------------------------------------------------
// Totals: what the receipts of a shift add up to.
// ---------------------------------------------------------------------------

/** A sum crosses the driver as text and becomes a bigint here, never a float. */
function sumAsText(column: AnyPgColumn) {
  return sql<string>`coalesce(sum(${column}), 0)::text`;
}

function basisPoints(raw: number, what: string): BasisPoints {
  const parsed = parseBasisPoints(raw);
  if (!isOk(parsed)) throw new Error(`computeTillShiftTotals: ${what} ${raw} is not a rate`);
  return parsed.value;
}

/**
 * When the last receipt of a shift was issued, or `null` for a shift
 * without receipts. Closing uses it so that a shift never ends before
 * its last receipt, whatever two servers' clocks say.
 */
export async function findLastReceiptTimeOfShift(
  tx: TenantTx,
  shiftId: TillShiftId,
): Promise<Date | null> {
  const rows = await tx
    .select({ last: sql<Date | null>`max(${receipts.issuedAt})` })
    .from(receipts)
    .where(eq(receipts.shiftId, shiftId));
  const last = rows[0]?.last ?? null;
  // An aggregate comes back as the driver's raw value, not through the
  // column's own mapping.
  return last === null ? null : new Date(last);
}

/**
 * What the receipts and cash movements of a shift add up to
 * (`TillShiftTotals`). Four aggregate queries; every cancellation and
 * every reversal counts with its negative amounts.
 *
 * For an open shift, read this under the register's numbering lock when
 * the answer has to be exact (closing does); otherwise it is the figure
 * of a moment ago.
 */
export async function computeTillShiftTotals(
  tx: TenantTx,
  shift: TillShift,
): Promise<TillShiftTotals> {
  const currency = shift.openingFloat.currency;
  const m = (text: string): Money => money(BigInt(text), currency);
  const ofShift = eq(receipts.shiftId, shift.id);

  const byKindAndMethod = await tx
    .select({
      kind: receipts.kind,
      paymentMethod: receipts.paymentMethod,
      count: sql<number>`count(*)::int`,
      total: sumAsText(receipts.total),
      totalNet: sumAsText(receipts.totalNet),
      totalVat: sumAsText(receipts.totalVat),
      totalConsumptionTax: sumAsText(receipts.totalConsumptionTax),
    })
    .from(receipts)
    .where(ofShift)
    .groupBy(receipts.kind, receipts.paymentMethod);

  const taxRows = await tx
    .select({
      vatRateBp: receiptTaxes.vatRateBp,
      consumptionTaxRateBp: receiptTaxes.consumptionTaxRateBp,
      gross: sumAsText(receiptTaxes.gross),
      net: sumAsText(receiptTaxes.net),
      vat: sumAsText(receiptTaxes.vat),
      consumptionTax: sumAsText(receiptTaxes.consumptionTax),
    })
    .from(receiptTaxes)
    .innerJoin(receipts, eq(receipts.id, receiptTaxes.receiptId))
    .where(ofShift)
    .groupBy(receiptTaxes.vatRateBp, receiptTaxes.consumptionTaxRateBp)
    .orderBy(receiptTaxes.vatRateBp, receiptTaxes.consumptionTaxRateBp);

  const staffRows = await tx
    .select({
      staffMemberId: receipts.staffMemberId,
      // The name as it stands on the receipts. One person, one name per
      // shift in practice; if it was changed in between, the later
      // spelling in alphabetical order is shown.
      name: sql<string>`max(${receipts.operatorName})`,
      saleCount: sql<number>`(count(*) filter (where ${receipts.kind} = 'sale'))::int`,
      cancellationCount: sql<number>`(count(*) filter (where ${receipts.kind} = 'cancellation'))::int`,
      total: sumAsText(receipts.total),
    })
    .from(receipts)
    .where(ofShift)
    .groupBy(receipts.staffMemberId)
    .orderBy(sql`max(${receipts.operatorName})`, receipts.staffMemberId);

  const movementRows = await tx
    .select({
      kind: tillCashMovements.kind,
      // A reversal takes one movement back out of the count.
      count: sql<number>`(count(*) filter (where ${tillCashMovements.reversesMovementId} is null) - count(*) filter (where ${tillCashMovements.reversesMovementId} is not null))::int`,
      total: sumAsText(tillCashMovements.amount),
    })
    .from(tillCashMovements)
    .where(eq(tillCashMovements.shiftId, shift.id))
    .groupBy(tillCashMovements.kind);

  const cashMovements = CASH_MOVEMENT_KINDS.map((kind) => {
    const row = movementRows.find((r) => r.kind === kind);
    return { kind, count: row?.count ?? 0, total: m(row?.total ?? '0') };
  });

  const countOf = (kind: string): number =>
    byKindAndMethod.filter((r) => r.kind === kind).reduce((n, r) => n + r.count, 0);

  const byPaymentMethod = PAYMENT_METHODS.map((paymentMethod) => ({
    paymentMethod,
    total: sumOf(
      currency,
      byKindAndMethod.filter((r) => r.paymentMethod === paymentMethod).map((r) => m(r.total)),
    ),
  }));
  const cash = byPaymentMethod.find((p) => p.paymentMethod === 'cash');
  if (cash === undefined) throw new Error('computeTillShiftTotals: no cash total');
  // The float, what was taken in cash, and each kind of movement with
  // the sign of what it does to the drawer.
  const expectedCash = sumOf(currency, [
    shift.openingFloat,
    cash.total,
    ...cashMovements.map((movement) =>
      multiply(movement.total, CASH_MOVEMENT_DRAWER_SIGN[movement.kind]),
    ),
  ]);

  return {
    saleCount: countOf('sale'),
    cancellationCount: countOf('cancellation'),
    total: sumOf(
      currency,
      byKindAndMethod.map((r) => m(r.total)),
    ),
    totalNet: sumOf(
      currency,
      byKindAndMethod.map((r) => m(r.totalNet)),
    ),
    totalVat: sumOf(
      currency,
      byKindAndMethod.map((r) => m(r.totalVat)),
    ),
    totalConsumptionTax: sumOf(
      currency,
      byKindAndMethod.map((r) => m(r.totalConsumptionTax)),
    ),
    byPaymentMethod,
    taxes: taxRows.map((r) => ({
      vatRateBp: basisPoints(r.vatRateBp, 'VAT rate'),
      consumptionTaxRateBp: basisPoints(r.consumptionTaxRateBp, 'consumption tax rate'),
      gross: m(r.gross),
      net: m(r.net),
      vat: m(r.vat),
      consumptionTax: m(r.consumptionTax),
    })),
    byStaffMember: staffRows.map((r) => ({
      staffMemberId: r.staffMemberId,
      name: r.name,
      saleCount: r.saleCount,
      cancellationCount: r.cancellationCount,
      total: m(r.total),
    })),
    cashMovements,
    expectedCash,
  };
}

// ---------------------------------------------------------------------------
// Findings: what of a venue's till needs attention (docs/modules/till.md).
// ---------------------------------------------------------------------------

/** Every open shift of a business unit, oldest first. */
export async function listOpenTillShifts(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<TillShift[]> {
  const rows = await tx
    .select()
    .from(tillShifts)
    .where(and(eq(tillShifts.businessUnitId, businessUnitId), isNull(tillShifts.closedAt)))
    .orderBy(tillShifts.openedAt);
  return rows.map(rowToTillShift);
}

/** The shifts of a business unit closed at or after `since` whose counted cash differs from the expected, oldest first. */
export async function listShiftsClosedWithDifference(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  since: Date,
): Promise<TillShift[]> {
  const rows = await tx
    .select()
    .from(tillShifts)
    .where(
      and(
        eq(tillShifts.businessUnitId, businessUnitId),
        gte(tillShifts.closedAt, since),
        ne(tillShifts.countedCash, tillShifts.expectedCash),
      ),
    )
    .orderBy(tillShifts.closedAt);
  return rows.map(rowToTillShift);
}

/** How many receipts of a business unit are not fiscalized yet, and when the oldest of them was issued. */
export async function countUnfiscalizedReceipts(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<{ count: number; oldestIssuedAt: Date | null }> {
  const [row] = await tx
    .select({
      count: sql<number>`count(*)::int`,
      oldest: sql<string | null>`min(${receipts.issuedAt})::text`,
    })
    .from(receipts)
    .where(and(eq(receipts.businessUnitId, businessUnitId), eq(receipts.fiscalStatus, 'pending')));
  return {
    count: row?.count ?? 0,
    oldestIssuedAt: row?.oldest ? new Date(row.oldest) : null,
  };
}
