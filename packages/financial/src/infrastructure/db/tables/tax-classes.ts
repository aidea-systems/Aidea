import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { boolean, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { legalEntityIdColumn, taxClassIdColumn } from '../branded-ids.js';

/**
 * `app.tax_classes` — a named combination of tax rates per legal entity.
 * See migration 0017 for the constraints, docs/domain-model.md
 * "TaxClass" for the prose model and ADR 0020 for the rate
 * representation.
 *
 * The two rate columns are plain `integer` (basis points). They are not
 * branded here: the row to domain mapper lifts them into `BasisPoints`
 * with `parseBasisPoints`, the same way closed-enum text columns are
 * parsed, and a value the DB CHECKs should have refused throws.
 */
export const taxClasses = appSchema.table('tax_classes', {
  id: taxClassIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  name: text('name').notNull(),
  vatRateBp: integer('vat_rate_bp').notNull(),
  consumptionTaxRateBp: integer('consumption_tax_rate_bp').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
