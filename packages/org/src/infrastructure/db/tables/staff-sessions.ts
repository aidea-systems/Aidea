import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { businessUnitIdColumn, staffMemberIdColumn, staffSessionIdColumn } from '../branded-ids.js';

/**
 * `app.staff_sessions` — a staff member logged in at a business unit,
 * from a PIN check until log-out. See migration 0006 and
 * docs/modules/org.md "StaffSession".
 *
 * `token_hash` is the SHA-256 of the session's token; the token itself
 * is never stored. `ended_reason` is plain `text`; the row to domain
 * mapper narrows it.
 */
export const staffSessions = appSchema.table('staff_sessions', {
  id: staffSessionIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  staffMemberId: staffMemberIdColumn('staff_member_id').notNull(),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  endedReason: text('ended_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
