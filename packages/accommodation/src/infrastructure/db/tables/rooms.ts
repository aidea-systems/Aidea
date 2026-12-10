import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { boolean, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { businessUnitIdColumn, roomIdColumn, roomTypeIdColumn } from '../branded-ids.js';

/**
 * `app.rooms` — one room a guest can be put in. See migration 0000 for
 * the constraints and docs/modules/accommodation.md for the prose model.
 */
export const rooms = appSchema.table('rooms', {
  id: roomIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  roomTypeId: roomTypeIdColumn('room_type_id').notNull(),
  number: text('number').notNull(),
  floor: integer('floor').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
