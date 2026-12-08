import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { bigint, integer, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { articleIdColumn, receiptIdColumn, taxClassIdColumn } from '../branded-ids.js';
import { receipts } from './receipts.js';

/**
 * `app.receipt_lines` — what was sold on a receipt, with the article's
 * name, group, price and tax rates as they were at issue. Insert-only.
 * See migration 0000.
 *
 * The foreign keys to `app.articles` (catalog) and `app.tax_classes`
 * (financial) are declared in the migration only.
 */
export const receiptLines = appSchema.table('receipt_lines', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  receiptId: receiptIdColumn('receipt_id')
    .notNull()
    .references(() => receipts.id),
  lineNumber: integer('line_number').notNull(),
  articleId: articleIdColumn('article_id').notNull(),
  articleName: text('article_name').notNull(),
  articleGroupName: text('article_group_name'),
  quantity: integer('quantity').notNull(),
  unitPrice: bigint('unit_price', { mode: 'bigint' }).notNull(),
  lineTotal: bigint('line_total', { mode: 'bigint' }).notNull(),
  taxClassId: taxClassIdColumn('tax_class_id').notNull(),
  vatRateBp: integer('vat_rate_bp').notNull(),
  consumptionTaxRateBp: integer('consumption_tax_rate_bp').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
