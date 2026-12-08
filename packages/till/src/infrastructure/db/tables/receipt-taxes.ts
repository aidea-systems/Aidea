import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { bigint, integer, timestamp, uuid } from 'drizzle-orm/pg-core';
import { receiptIdColumn } from '../branded-ids.js';
import { receipts } from './receipts.js';

/**
 * `app.receipt_taxes` — a receipt's tax breakdown, one row per pair of
 * rates on it (ADR 0022, decision 3). Insert-only. See migration 0000.
 */
export const receiptTaxes = appSchema.table('receipt_taxes', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  receiptId: receiptIdColumn('receipt_id')
    .notNull()
    .references(() => receipts.id),
  vatRateBp: integer('vat_rate_bp').notNull(),
  consumptionTaxRateBp: integer('consumption_tax_rate_bp').notNull(),
  gross: bigint('gross', { mode: 'bigint' }).notNull(),
  net: bigint('net', { mode: 'bigint' }).notNull(),
  vat: bigint('vat', { mode: 'bigint' }).notNull(),
  consumptionTax: bigint('consumption_tax', { mode: 'bigint' }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
