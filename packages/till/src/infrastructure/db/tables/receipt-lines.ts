import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { bigint, integer, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  accountIdColumn,
  articleIdColumn,
  receiptIdColumn,
  taxClassIdColumn,
} from '../branded-ids.js';
import { receipts } from './receipts.js';

/**
 * `app.receipt_lines` — what was sold on a receipt, with the article's
 * name, group, price and tax rates as they were at issue. Insert-only.
 * See migration 0000.
 *
 * Since migration 0004 a line need not be an article: on a receipt for
 * another module's document `article_id` is empty and `article_name`
 * holds the module's words. A pass-through line has no tax class either
 * and names the account it is owed to.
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
  articleId: articleIdColumn('article_id'),
  articleName: text('article_name').notNull(),
  articleGroupName: text('article_group_name'),
  quantity: integer('quantity').notNull(),
  unitPrice: bigint('unit_price', { mode: 'bigint' }).notNull(),
  lineTotal: bigint('line_total', { mode: 'bigint' }).notNull(),
  taxClassId: taxClassIdColumn('tax_class_id'),
  passThroughAccountId: accountIdColumn('pass_through_account_id'),
  vatRateBp: integer('vat_rate_bp').notNull(),
  consumptionTaxRateBp: integer('consumption_tax_rate_bp').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
