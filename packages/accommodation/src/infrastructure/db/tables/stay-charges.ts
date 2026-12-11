import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { bigint, date, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  businessUnitIdColumn,
  receiptIdColumn,
  roomReservationIdColumn,
  stayChargeIdColumn,
  stayInvoiceIdColumn,
  taxClassIdColumn,
} from '../branded-ids.js';

/**
 * The departments a charge can be added under by hand. Paired with the
 * DB CHECK `stay_charges_department_check` and with the tax class
 * columns of `app.accommodation_bill_settings`, both in migration 0002
 * (ADR 0012).
 */
export const CHARGE_DEPARTMENTS = ['minibar', 'restaurant', 'bar', 'laundry', 'other'] as const;

/**
 * `app.stay_charges` — what a person added to a stay's bill, and what
 * took it off again. Insert-only. See migration 0002 for the
 * constraints and docs/modules/accommodation.md, "StayCharge".
 *
 * `charged_on` is a calendar date: a `Date` at UTC midnight.
 */
export const stayCharges = appSchema.table('stay_charges', {
  id: stayChargeIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  reservationId: roomReservationIdColumn('reservation_id').notNull(),
  department: text('department').notNull(),
  description: text('description').notNull(),
  taxClassId: taxClassIdColumn('tax_class_id').notNull(),
  amount: bigint('amount', { mode: 'bigint' }).notNull(),
  currency: text('currency').notNull(),
  chargedOn: date('charged_on', { mode: 'date' }).notNull(),
  removesChargeId: stayChargeIdColumn('removes_charge_id'),
  reason: text('reason'),
  clientRequestId: uuid('client_request_id'),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * `app.stay_bill_lines` — which lines of a stay were moved to its
 * second bill. A line with no row is on the first. See migration 0002.
 */
export const stayBillLines = appSchema.table(
  'stay_bill_lines',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
    reservationId: roomReservationIdColumn('reservation_id').notNull(),
    lineKey: text('line_key').notNull(),
    bill: smallint('bill').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.reservationId, table.lineKey] })],
);

/**
 * `app.stay_invoices` — which receipt of the till a bill of a stay
 * became when it was paid. Insert-only. See migration 0003 and
 * docs/modules/accommodation.md, "StayInvoice".
 */
export const stayInvoices = appSchema.table('stay_invoices', {
  id: stayInvoiceIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  reservationId: roomReservationIdColumn('reservation_id').notNull(),
  bill: smallint('bill').notNull(),
  receiptId: receiptIdColumn('receipt_id').notNull(),
  receiptNumber: text('receipt_number').notNull(),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
  totalAmount: bigint('total_amount', { mode: 'bigint' }).notNull(),
  currency: text('currency').notNull(),
  paymentMethod: text('payment_method').notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // Set together when the invoice is cancelled (migration 0004).
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelledBy: uuid('cancelled_by'),
  cancellationReason: text('cancellation_reason'),
  cancellationReceiptId: receiptIdColumn('cancellation_receipt_id'),
  cancellationReceiptNumber: text('cancellation_receipt_number'),
  cancellationClientRequestId: uuid('cancellation_client_request_id'),
});
