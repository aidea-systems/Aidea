import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { boolean, timestamp, uuid } from 'drizzle-orm/pg-core';
import { businessUnitIdColumn, staffMemberIdColumn } from '../branded-ids.js';

/**
 * `app.staff_business_units` — which business units a staff member
 * works at. One row per pair once ever assigned; un-assigning keeps the
 * row with `is_active = false`. See migration 0003.
 */
export const staffBusinessUnits = appSchema.table('staff_business_units', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  staffMemberId: staffMemberIdColumn('staff_member_id').notNull(),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
