import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  businessUnitIdColumn,
  foundItemIdColumn,
  roomIdColumn,
  roomReservationIdColumn,
} from '../branded-ids.js';

/**
 * What has become of a found item. Paired with the DB CHECK
 * `found_items_status_check` in migration 0012 (ADR 0012): change both,
 * in a new migration. `stored`, `returned` and `disposed` are the
 * frontend's strings; `handed-over` (to the police) is this module's.
 */
export const FOUND_ITEM_STATUSES = ['stored', 'returned', 'handed-over', 'disposed'] as const;

/**
 * `app.found_items` — something found at the venue that is not the
 * venue's. See migration 0012 for the constraints and
 * docs/modules/accommodation.md, "FoundItem", for the prose model.
 *
 * `status` is plain `text`; the row mapper lifts it.
 */
export const foundItems = appSchema.table('found_items', {
  id: foundItemIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  description: text('description').notNull(),
  roomId: roomIdColumn('room_id'),
  reservationId: roomReservationIdColumn('reservation_id'),
  storage: text('storage').notNull(),
  status: text('status').notNull().default('stored'),
  foundAt: timestamp('found_at', { withTimezone: true }).notNull(),
  foundBy: uuid('found_by').notNull(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedBy: uuid('closed_by'),
  closingNote: text('closing_note'),
  clientRequestId: uuid('client_request_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
