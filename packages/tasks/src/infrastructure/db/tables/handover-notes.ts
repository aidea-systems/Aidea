import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { businessUnitIdColumn, handoverNoteIdColumn } from '../branded-ids.js';

/**
 * `app.handover_notes` — what a department's shift that is ending tells
 * the one that takes over. See migration 0002 for the constraints and
 * docs/modules/tasks.md, "HandoverNote", for the prose model.
 *
 * `department` is plain `text`; the row mapper lifts it. The text of a
 * note is the column `body`.
 */
export const handoverNotes = appSchema.table('handover_notes', {
  id: handoverNoteIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  department: text('department').notNull(),
  shift: text('shift').notNull(),
  body: text('body').notNull(),
  writtenAt: timestamp('written_at', { withTimezone: true }).notNull(),
  writtenBy: uuid('written_by').notNull(),
  acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
  acknowledgedBy: uuid('acknowledged_by'),
  clientRequestId: uuid('client_request_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
