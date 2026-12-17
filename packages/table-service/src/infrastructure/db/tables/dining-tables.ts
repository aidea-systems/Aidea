import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { boolean, integer, jsonb, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { businessUnitIdColumn, diningAreaIdColumn, diningTableIdColumn } from '../branded-ids.js';

/**
 * `app.dining_tables` — a table a guest sits at. See migrations 0000 and
 * 0001 (outline and place on a plan) for the constraints and
 * docs/modules/table-service.md for the prose model.
 */
export const diningTables = appSchema.table('dining_tables', {
  id: diningTableIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  diningAreaId: diningAreaIdColumn('dining_area_id').notNull(),
  label: text('label').notNull(),
  seats: integer('seats').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  // A closed set held by `dining_tables_shape_check`; the row mapper parses it.
  shape: text('shape').notNull().default('square'),
  // Both or neither (`dining_tables_plan_position_check`).
  planX: smallint('plan_x'),
  planY: smallint('plan_y'),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
