import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { bigint, boolean, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { businessUnitIdColumn, roomTypeIdColumn } from '../branded-ids.js';

/**
 * `app.room_types` — a kind of room a venue lets. See migration 0000 for
 * the constraints and docs/modules/accommodation.md for the prose model.
 *
 * Foreign keys to other modules' tables are declared in the migration
 * only: this module does not import their table definitions.
 */
export const roomTypes = appSchema.table('room_types', {
  id: roomTypeIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  name: text('name').notNull(),
  capacity: integer('capacity').notNull(),
  rateAmount: bigint('rate_amount', { mode: 'bigint' }).notNull(),
  rateCurrency: text('rate_currency').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
