import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { boolean, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { articleGroupIdColumn, businessUnitIdColumn } from '../branded-ids.js';

/**
 * `app.article_groups` — a named group of articles of one business unit.
 * See migration 0000 for the constraints and docs/modules/catalog.md for
 * the prose model.
 *
 * `business_unit_id` references `app.business_units`, a table owned by
 * the org module. The foreign key is declared in the migration only:
 * this module does not import org's table definitions.
 */
export const articleGroups = appSchema.table('article_groups', {
  id: articleGroupIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  name: text('name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
