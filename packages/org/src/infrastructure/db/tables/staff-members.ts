import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { boolean, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { staffMemberIdColumn } from '../branded-ids.js';

/**
 * `app.staff_members` — a person who works at the tenant's venues and
 * identifies themselves with a PIN. See migration 0003 for the
 * constraints and docs/modules/org.md "StaffMember" for the prose model.
 *
 * `pin_hash` never leaves this package: the row to domain mapper drops
 * it, and only the PIN services read it.
 */
export const staffMembers = appSchema.table('staff_members', {
  id: staffMemberIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  name: text('name').notNull(),
  oib: text('oib'),
  pinHash: text('pin_hash').notNull(),
  failedPinAttempts: integer('failed_pin_attempts').notNull().default(0),
  pinLockedUntil: timestamp('pin_locked_until', { withTimezone: true }),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  // A set from STAFF_PERMISSIONS in @bi/org-api; the mapper narrows it.
  permissions: text('permissions').array().notNull().default(sql`'{}'::text[]`),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
