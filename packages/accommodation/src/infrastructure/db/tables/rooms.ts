import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { boolean, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { businessUnitIdColumn, roomIdColumn, roomTypeIdColumn } from '../branded-ids.js';

/**
 * How clean a room is. Paired with the DB CHECK
 * `rooms_housekeeping_status_check` in migration 0001 (ADR 0012).
 */
export const ROOM_HOUSEKEEPING_STATUSES = ['clean', 'inspected', 'dirty'] as const;

/**
 * `app.rooms` — one room a guest can be put in. See migrations 0000 and
 * 0001 for the constraints and docs/modules/accommodation.md for the
 * prose model.
 *
 * `housekeeping_status` is plain `text`; the row mapper lifts it. The
 * three `out_of_order_*` columns are set together or not at all.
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
  housekeepingStatus: text('housekeeping_status').notNull().default('clean'),
  outOfOrderSince: timestamp('out_of_order_since', { withTimezone: true }),
  outOfOrderReason: text('out_of_order_reason'),
  outOfOrderBy: uuid('out_of_order_by'),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
