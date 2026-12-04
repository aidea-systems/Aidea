import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { boolean, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { businessUnitIdColumn } from '../branded-ids.js';
import { businessUnits } from './business-units.js';

/**
 * `app.business_unit_modules` — whether a switchable module is on for a
 * business unit. See migration 0002 for the constraints and "Module
 * switch" in docs/modules/org.md for the prose model.
 *
 * `id` is internal: a switch is addressed by business unit and module
 * key, so there is no branded ID type for it.
 */
export const businessUnitModules = appSchema.table('business_unit_modules', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id')
    .notNull()
    .references(() => businessUnits.id),
  moduleKey: text('module_key').notNull(),
  isEnabled: boolean('is_enabled').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
