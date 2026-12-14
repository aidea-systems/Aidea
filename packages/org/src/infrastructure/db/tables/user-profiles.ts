import { appSchema, tenants } from '@bi/db';
import { primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { staffMemberIdColumn } from '../branded-ids.js';

/**
 * `app.user_profiles` — what the organisation knows about a signed-in
 * user. See migration 0008 and docs/modules/org.md "UserProfile".
 *
 * Keyed by tenant and user; there is no generated id.
 */
export const userProfiles = appSchema.table(
  'user_profiles',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    userId: uuid('user_id').notNull(),
    displayName: text('display_name'),
    email: text('email'),
    staffMemberId: staffMemberIdColumn('staff_member_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ name: 'user_profiles_pkey', columns: [table.tenantId, table.userId] }),
  }),
);
