import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { boolean, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { businessPremisesIdColumn, legalEntityIdColumn } from '../branded-ids.js';

/**
 * `app.business_premises` — a place of business registered with the tax
 * authority. See migration 0018 for the constraints and
 * docs/domain-model.md "BusinessPremises" for the prose model.
 *
 * `code` is plain `text`; the row to domain mapper lifts it into
 * `BusinessPremisesCode` with the parser, like a closed-enum column.
 */
export const businessPremises = appSchema.table('business_premises', {
  id: businessPremisesIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  addressStreet: text('address_street').notNull(),
  addressPostalCode: text('address_postal_code').notNull(),
  addressCity: text('address_city').notNull(),
  addressCountry: text('address_country').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
