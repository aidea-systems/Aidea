import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { boolean, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { businessUnitIdColumn, legalEntityIdColumn } from '../branded-ids.js';

/**
 * `app.business_units` — one operating unit of a legal entity. See
 * migrations 0000, 0004 and 0005 for the constraints and docs/modules/org.md
 * for the prose model.
 *
 * `legal_entity_id` references `app.legal_entities`, a table owned by the
 * financial module. The foreign key is declared in the migration only:
 * this module does not import the financial module's table definitions,
 * and Drizzle does not need the reference for queries.
 *
 * `industry` is plain `text`; the row to domain mapper narrows it to the
 * `Industry` union. `parent_unit_id` is set for an outlet and points at
 * another row of this table. `time_zone` (migration 0005) is an IANA
 * name.
 */
export const businessUnits = appSchema.table('business_units', {
  id: businessUnitIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  name: text('name').notNull(),
  industry: text('industry').notNull(),
  parentUnitId: businessUnitIdColumn('parent_unit_id'),
  city: text('city'),
  address: text('address'),
  businessDayStartHour: integer('business_day_start_hour').notNull().default(0),
  // Plain `text`; the row to domain mapper lifts it into `TimeZone`.
  timeZone: text('time_zone').notNull().default('Europe/Zagreb'),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
