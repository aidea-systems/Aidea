import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { integer, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  articleIdColumn,
  businessUnitIdColumn,
  staffMemberIdColumn,
  tabIdColumn,
  tabLineIdColumn,
} from '../branded-ids.js';

/**
 * `app.tab_lines` — one thing put on a tab, or one thing taken off it.
 * Insert-only. See migration 0000 for the constraints and
 * docs/modules/table-service.md for the prose model.
 */
export const tabLines = appSchema.table('tab_lines', {
  id: tabLineIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  tabId: tabIdColumn('tab_id').notNull(),
  lineNumber: integer('line_number').notNull(),
  articleId: articleIdColumn('article_id').notNull(),
  quantity: integer('quantity').notNull(),
  removesLineId: tabLineIdColumn('removes_line_id'),
  removalReason: text('removal_reason'),
  addedAt: timestamp('added_at', { withTimezone: true }).notNull(),
  addedByStaffMemberId: staffMemberIdColumn('added_by_staff_member_id').notNull(),
  addedByName: text('added_by_name').notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestPosition: integer('request_position').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
