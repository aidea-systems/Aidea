import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { boolean, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { accessGrantIdColumn, businessUnitIdColumn, legalEntityIdColumn } from '../branded-ids.js';

/**
 * `app.access_grants` — a role a signed-in user holds at a place in the
 * organisation. See migration 0007 and docs/modules/org.md
 * "AccessGrant".
 *
 * `role_id` and `place_kind` are plain `text`; the row to domain mapper
 * narrows the place and leaves the role's id as the string it is (which
 * ids name a role is not this module's knowledge).
 */
export const accessGrants = appSchema.table('access_grants', {
  id: accessGrantIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userId: uuid('user_id').notNull(),
  roleId: text('role_id').notNull(),
  placeKind: text('place_kind').notNull(),
  legalEntityId: legalEntityIdColumn('legal_entity_id'),
  businessUnitId: businessUnitIdColumn('business_unit_id'),
  withOutlets: boolean('with_outlets').notNull().default(false),
  grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
  grantedBy: uuid('granted_by').notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedBy: uuid('revoked_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
