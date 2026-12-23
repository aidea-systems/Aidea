import type {
  AccountId,
  BusinessUnitId,
  LegalEntityId,
  Money,
  ReceiptId,
  RoomReservationId,
  StayChargeId,
  StayInvoiceId,
  TaxClassId,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import { and, asc, eq, sql } from 'drizzle-orm';
import { type BillSettings, rowToBillSettings } from '../../domain/bill-settings.js';
import type { BillNumber } from '../../domain/guest-bill.js';
import {
  type ChargeDepartment,
  type StayCharge,
  rowToStayCharge,
} from '../../domain/stay-charge.js';
import {
  type InvoicePaymentMethod,
  type StayInvoice,
  rowToStayInvoice,
} from '../../domain/stay-invoice.js';
import { accommodationBillSettings } from '../db/tables/bill-settings.js';
import { stayBillLines, stayCharges, stayInvoices } from '../db/tables/stay-charges.js';

// ---------------------------------------------------------------------------
// Settings.
// ---------------------------------------------------------------------------

/** A venue's bill settings, or `null` when none were ever set. */
export async function findBillSettings(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<BillSettings | null> {
  const rows = await tx
    .select()
    .from(accommodationBillSettings)
    .where(eq(accommodationBillSettings.businessUnitId, businessUnitId))
    .limit(1);
  const row = rows[0];
  return row ? rowToBillSettings(row) : null;
}

export type BillSettingsData = {
  tenantId: string;
  businessUnitId: BusinessUnitId;
  legalEntityId: LegalEntityId;
  roomTaxClassId: TaxClassId;
  departmentTaxClasses: Record<ChargeDepartment, TaxClassId | null>;
  touristTaxSummer: Money;
  touristTaxWinter: Money;
  touristTaxAccountId: AccountId | null;
  metadata: Record<string, unknown>;
};

/** Create a venue's bill settings or replace them whole. */
export async function writeBillSettings(
  tx: TenantTx,
  data: BillSettingsData,
): Promise<BillSettings> {
  const values = {
    legalEntityId: data.legalEntityId,
    roomTaxClassId: data.roomTaxClassId,
    minibarTaxClassId: data.departmentTaxClasses.minibar,
    restaurantTaxClassId: data.departmentTaxClasses.restaurant,
    barTaxClassId: data.departmentTaxClasses.bar,
    laundryTaxClassId: data.departmentTaxClasses.laundry,
    otherTaxClassId: data.departmentTaxClasses.other,
    touristTaxSummerAmount: data.touristTaxSummer.amount,
    touristTaxWinterAmount: data.touristTaxWinter.amount,
    currency: data.touristTaxSummer.currency,
    touristTaxAccountId: data.touristTaxAccountId,
    metadata: data.metadata,
  };
  const written = await tx
    .insert(accommodationBillSettings)
    .values({ tenantId: data.tenantId, businessUnitId: data.businessUnitId, ...values })
    .onConflictDoUpdate({
      target: accommodationBillSettings.businessUnitId,
      set: { ...values, updatedAt: sql`now()` },
    })
    .returning();
  const row = written[0];
  if (!row) throw new Error('writeBillSettings: returning() yielded no row');
  return rowToBillSettings(row);
}

// ---------------------------------------------------------------------------
// Charges.
// ---------------------------------------------------------------------------

/** Every row of a stay's charges, charges and removals, oldest first. */
export async function listStayCharges(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  reservationId: RoomReservationId,
): Promise<StayCharge[]> {
  const rows = await tx
    .select()
    .from(stayCharges)
    .where(
      and(
        eq(stayCharges.businessUnitId, businessUnitId),
        eq(stayCharges.reservationId, reservationId),
      ),
    )
    .orderBy(asc(stayCharges.createdAt), asc(stayCharges.id));
  return rows.map(rowToStayCharge);
}

/** The charge a request with this client request id added in this business unit, or `null`. */
export async function findStayChargeByClientRequestId(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  clientRequestId: string,
): Promise<StayCharge | null> {
  const rows = await tx
    .select()
    .from(stayCharges)
    .where(
      and(
        eq(stayCharges.businessUnitId, businessUnitId),
        eq(stayCharges.clientRequestId, clientRequestId),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? rowToStayCharge(row) : null;
}

export type StayChargeInsertData = {
  tenantId: string;
  businessUnitId: BusinessUnitId;
  reservationId: RoomReservationId;
  department: ChargeDepartment;
  description: string;
  taxClassId: TaxClassId;
  amount: Money;
  chargedOn: Date;
  removesChargeId: StayChargeId | null;
  reason: string | null;
  clientRequestId: string | null;
  createdBy: string;
};

/**
 * Insert a charge or a removal. **The caller holds the reservation's
 * row.** Throws on `stay_charges_removes_unique` (the charge was taken
 * off already), on `stay_charges_unit_request_unique` (a racing copy of
 * the request) and on the trigger `stay_charges_consistency_check`.
 */
export async function insertStayCharge(
  tx: TenantTx,
  data: StayChargeInsertData,
): Promise<StayCharge> {
  const { amount, ...rest } = data;
  const inserted = await tx
    .insert(stayCharges)
    .values({ ...rest, amount: amount.amount, currency: amount.currency })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error('insertStayCharge: returning() yielded no row');
  return rowToStayCharge(row);
}

/** A request id for a charge that is written as part of another request. Generated by Postgres, like every id. */
export async function newStayChargeRequestId(tx: TenantTx): Promise<string> {
  const rows = await tx.execute(sql`select gen_random_uuid() as id`);
  const id = rows[0]?.id;
  if (typeof id !== 'string') throw new Error('newStayChargeRequestId: no id came back');
  return id;
}

/** The unique index that stops a racing copy of the request that adds a charge. */
export function isStayChargeRequestRaceViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'stay_charges_unit_request_unique';
}

// ---------------------------------------------------------------------------
// The second bill.
// ---------------------------------------------------------------------------

/** The keys of a stay's lines that are on its second bill. */
export async function listSecondBillKeys(
  tx: TenantTx,
  reservationId: RoomReservationId,
): Promise<Set<string>> {
  const rows = await tx
    .select({ lineKey: stayBillLines.lineKey })
    .from(stayBillLines)
    .where(and(eq(stayBillLines.reservationId, reservationId), eq(stayBillLines.bill, 2)));
  return new Set(rows.map((row) => row.lineKey));
}

/** Say which bill a line is on. **The caller holds the reservation's row.** */
export async function writeBillOfLine(
  tx: TenantTx,
  data: {
    tenantId: string;
    businessUnitId: BusinessUnitId;
    reservationId: RoomReservationId;
    lineKey: string;
    bill: BillNumber;
  },
): Promise<void> {
  await tx
    .insert(stayBillLines)
    .values(data)
    .onConflictDoUpdate({
      target: [stayBillLines.reservationId, stayBillLines.lineKey],
      set: { bill: data.bill, updatedAt: sql`now()` },
    });
}

// ---------------------------------------------------------------------------
// Invoices.
// ---------------------------------------------------------------------------

/** The invoices of a stay, standing and cancelled, bill A before bill B and each bill's oldest first. */
export async function listStayInvoices(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  reservationId: RoomReservationId,
): Promise<StayInvoice[]> {
  const rows = await tx
    .select()
    .from(stayInvoices)
    .where(
      and(
        eq(stayInvoices.businessUnitId, businessUnitId),
        eq(stayInvoices.reservationId, reservationId),
      ),
    )
    .orderBy(asc(stayInvoices.bill), asc(stayInvoices.issuedAt), asc(stayInvoices.createdAt));
  return rows.map(rowToStayInvoice);
}

/** An invoice of a stay by its id, or `null`: also for an invoice of another stay or venue. */
export async function findStayInvoiceById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  reservationId: RoomReservationId,
  id: StayInvoiceId,
): Promise<StayInvoice | null> {
  const rows = await tx
    .select()
    .from(stayInvoices)
    .where(
      and(
        eq(stayInvoices.id, id),
        eq(stayInvoices.businessUnitId, businessUnitId),
        eq(stayInvoices.reservationId, reservationId),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? rowToStayInvoice(row) : null;
}

/**
 * Record that an invoice was cancelled by this receipt of the till.
 * **The caller holds the reservation's row**, and the till has written
 * the cancellation in this transaction: the trigger
 * `stay_invoices_cancellation_check` looks for it, and refuses an
 * invoice that is cancelled already.
 */
export async function markStayInvoiceCancelled(
  tx: TenantTx,
  id: StayInvoiceId,
  data: {
    at: Date;
    by: string;
    reason: string;
    receiptId: ReceiptId;
    receiptNumber: string;
    clientRequestId: string;
  },
): Promise<StayInvoice> {
  const updated = await tx
    .update(stayInvoices)
    .set({
      cancelledAt: data.at,
      cancelledBy: data.by,
      cancellationReason: data.reason,
      cancellationReceiptId: data.receiptId,
      cancellationReceiptNumber: data.receiptNumber,
      cancellationClientRequestId: data.clientRequestId,
    })
    .where(eq(stayInvoices.id, id))
    .returning();
  const row = updated[0];
  if (!row) throw new Error(`markStayInvoiceCancelled: stay invoice ${id} is not there`);
  return rowToStayInvoice(row);
}

/** The invoice a request with this client request id made in this business unit, or `null`. */
export async function findStayInvoiceByClientRequestId(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  clientRequestId: string,
): Promise<StayInvoice | null> {
  const rows = await tx
    .select()
    .from(stayInvoices)
    .where(
      and(
        eq(stayInvoices.businessUnitId, businessUnitId),
        eq(stayInvoices.clientRequestId, clientRequestId),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? rowToStayInvoice(row) : null;
}

/**
 * An id for an invoice that is about to be written. Asked of Postgres
 * first because the till's receipt names the invoice as the document
 * it is for, and is issued before the row that it names.
 */
export async function newStayInvoiceId(tx: TenantTx): Promise<StayInvoiceId> {
  const rows = await tx.execute(sql`select gen_random_uuid() as id`);
  const id = rows[0]?.id;
  if (typeof id !== 'string') throw new Error('newStayInvoiceId: no id came back');
  return id as StayInvoiceId;
}

/** Record that a bill was paid with this receipt. **The caller holds the reservation's row.** */
export async function insertStayInvoice(
  tx: TenantTx,
  data: {
    id: StayInvoiceId;
    tenantId: string;
    businessUnitId: BusinessUnitId;
    reservationId: RoomReservationId;
    bill: BillNumber;
    receiptId: ReceiptId;
    receiptNumber: string;
    issuedAt: Date;
    total: Money;
    paymentMethod: InvoicePaymentMethod;
    clientRequestId: string;
    createdBy: string;
  },
): Promise<StayInvoice> {
  const { total, ...rest } = data;
  const inserted = await tx
    .insert(stayInvoices)
    .values({ ...rest, totalAmount: total.amount, currency: total.currency })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error('insertStayInvoice: returning() yielded no row');
  return rowToStayInvoice(row);
}
