import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { bigint, date, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  businessUnitIdColumn,
  cashRegisterIdColumn,
  legalEntityIdColumn,
  receiptIdColumn,
  staffMemberIdColumn,
  tillRegisterIdColumn,
  tillShiftIdColumn,
  transactionIdColumn,
} from '../branded-ids.js';

/**
 * `app.receipts` — one sale, or the cancellation of one. See migration
 * 0000 for the constraints and the grants (the application roles can
 * change only the fiscal columns after the insert), migration 0001 for
 * cancellations and the commit-time check across a receipt's rows, and
 * docs/modules/till.md for the prose model.
 *
 * `cancels_receipt_id` points at another row of this table. The foreign
 * key (composite, with the business unit and the cash register) is
 * declared in the migration only.
 *
 * Closed-set text columns (`payment_method`, `currency`, `kind`,
 * `fiscal_status`, `fiscal_mode`) are plain `text()`; the row to domain
 * mapper parses them (CLAUDE.md, "Closed-enum string columns").
 *
 * The foreign keys to tables of other modules are declared in the
 * migration only.
 */
export const receipts = appSchema.table('receipts', {
  id: receiptIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  tillRegisterId: tillRegisterIdColumn('till_register_id').notNull(),
  cashRegisterId: cashRegisterIdColumn('cash_register_id').notNull(),
  premisesCode: text('premises_code').notNull(),
  registerCode: text('register_code').notNull(),
  numberYear: integer('number_year').notNull(),
  number: integer('number').notNull(),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
  businessDate: date('business_date', { mode: 'date' }).notNull(),
  staffMemberId: staffMemberIdColumn('staff_member_id').notNull(),
  operatorName: text('operator_name').notNull(),
  operatorOib: text('operator_oib').notNull(),
  paymentMethod: text('payment_method').notNull(),
  currency: text('currency').notNull(),
  total: bigint('total', { mode: 'bigint' }).notNull(),
  totalNet: bigint('total_net', { mode: 'bigint' }).notNull(),
  totalVat: bigint('total_vat', { mode: 'bigint' }).notNull(),
  totalConsumptionTax: bigint('total_consumption_tax', { mode: 'bigint' }).notNull(),
  // Migration 0004: what the pass-through lines come to, and the
  // document of another module the receipt was issued for.
  totalPassThrough: bigint('total_pass_through', { mode: 'bigint' }).notNull().default(0n),
  sourceModule: text('source_module'),
  sourceId: uuid('source_id'),
  // Migration 0005: the business the receipt is issued to, all three or
  // none. The OIB is plain text here; the row mapper parses it.
  buyerName: text('buyer_name'),
  buyerAddress: text('buyer_address'),
  buyerOib: text('buyer_oib'),
  clientRequestId: uuid('client_request_id').notNull(),
  transactionId: transactionIdColumn('transaction_id').notNull(),
  // Migration 0001: a receipt is a sale or the cancellation of one.
  kind: text('kind').notNull(),
  cancelsReceiptId: receiptIdColumn('cancels_receipt_id'),
  cancellationReason: text('cancellation_reason'),
  // Migration 0002: the till shift the receipt was issued in.
  shiftId: tillShiftIdColumn('shift_id').notNull(),
  fiscalStatus: text('fiscal_status').notNull().default('pending'),
  fiscalMode: text('fiscal_mode').notNull(),
  zki: text('zki'),
  jir: text('jir'),
  fiscalizedAt: timestamp('fiscalized_at', { withTimezone: true }),
  fiscalAttempts: integer('fiscal_attempts').notNull().default(0),
  fiscalLastError: jsonb('fiscal_last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
