import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { bigint, boolean, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  articleGroupIdColumn,
  articleIdColumn,
  businessUnitIdColumn,
  legalEntityIdColumn,
  taxClassIdColumn,
} from '../branded-ids.js';

/**
 * `app.articles` — one thing a business unit sells. See migration 0000
 * for the constraints and docs/modules/catalog.md for the prose model.
 *
 * The price is two columns, `price_amount` (bigint minor units) and
 * `price_currency`; the row to domain mapper joins them into `Money`.
 *
 * The foreign keys to `app.business_units` (org) and `app.tax_classes`
 * (financial) are declared in the migration only.
 */
export const articles = appSchema.table('articles', {
  id: articleIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  articleGroupId: articleGroupIdColumn('article_group_id').notNull(),
  name: text('name').notNull(),
  priceAmount: bigint('price_amount', { mode: 'bigint' }).notNull(),
  priceCurrency: text('price_currency').notNull(),
  taxClassId: taxClassIdColumn('tax_class_id').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
