import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { boolean, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { businessUnitIdColumn, ratePlanIdColumn } from '../branded-ids.js';

/**
 * `app.room_rate_plans` — a named adjustment of a room type's price. See
 * migration 0000 for the constraints and docs/modules/accommodation.md
 * for the prose model.
 */
export const roomRatePlans = appSchema.table('room_rate_plans', {
  id: ratePlanIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  name: text('name').notNull(),
  includes: text('includes'),
  adjustmentBp: integer('adjustment_bp').notNull().default(0),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
