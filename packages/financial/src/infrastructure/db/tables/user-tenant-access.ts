import { sql } from 'drizzle-orm';
import { boolean, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { appSchema } from '../app-schema.js';
import { tenants } from './tenants.js';

export const userTenantAccess = appSchema.table(
  'user_tenant_access',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    // Application-level reference to auth.users(id). Not a hard FK because
    // auth.* is Supabase-managed and FK constraints across that boundary are
    // fragile when Supabase evolves its schemas.
    userId: uuid('user_id').notNull(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    roles: text('roles').array().notNull().default(sql`'{}'::text[]`),
    isActive: boolean('is_active').notNull().default(true),
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userTenantUnique: unique('user_tenant_access_user_id_tenant_id_unique').on(
      table.userId,
      table.tenantId,
    ),
  }),
);
