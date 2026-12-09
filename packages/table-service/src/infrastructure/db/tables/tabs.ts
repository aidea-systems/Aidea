import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { integer, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  businessUnitIdColumn,
  diningTableIdColumn,
  receiptIdColumn,
  staffMemberIdColumn,
  tabIdColumn,
} from '../branded-ids.js';

/** The statuses of a tab. Paired with the DB CHECK `tabs_status_check` in migration 0000 (ADR 0012). */
export const TAB_STATUSES = ['open', 'paid', 'emptied'] as const;

/**
 * `app.tabs` — what one table has ordered and not yet paid. See
 * migration 0000 for the constraints and docs/modules/table-service.md
 * for the prose model.
 *
 * `status` is plain `text`; the row mapper lifts it into `TabStatus`.
 */
export const tabs = appSchema.table('tabs', {
  id: tabIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  diningTableId: diningTableIdColumn('dining_table_id').notNull(),
  status: text('status').notNull().default('open'),
  version: integer('version').notNull().default(0),
  openedAt: timestamp('opened_at', { withTimezone: true }).notNull(),
  openedByStaffMemberId: staffMemberIdColumn('opened_by_staff_member_id').notNull(),
  openedByName: text('opened_by_name').notNull(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedByStaffMemberId: staffMemberIdColumn('closed_by_staff_member_id'),
  closedByName: text('closed_by_name'),
  receiptId: receiptIdColumn('receipt_id'),
  paymentClientRequestId: uuid('payment_client_request_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
