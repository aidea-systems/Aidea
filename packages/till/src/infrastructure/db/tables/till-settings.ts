import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { jsonb, timestamp, uuid } from 'drizzle-orm/pg-core';
import { accountIdColumn, businessUnitIdColumn, legalEntityIdColumn } from '../branded-ids.js';

/**
 * `app.till_settings` — where a business unit's sales go in the ledger.
 * One row per business unit, identified by it. See migration 0000 for
 * the constraints and docs/modules/till.md for the prose model.
 *
 * The foreign keys to `app.business_units` (org) and `app.accounts`
 * (financial) are declared in the migration only: this module does not
 * import other modules' table definitions.
 */
export const tillSettings = appSchema.table('till_settings', {
  businessUnitId: businessUnitIdColumn('business_unit_id').primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  revenueAccountId: accountIdColumn('revenue_account_id').notNull(),
  vatAccountId: accountIdColumn('vat_account_id').notNull(),
  consumptionTaxAccountId: accountIdColumn('consumption_tax_account_id').notNull(),
  cardReceivablesAccountId: accountIdColumn('card_receivables_account_id').notNull(),
  // Migration 0003: for cash movements. Null until someone sets them.
  safeAccountId: accountIdColumn('safe_account_id'),
  paidOutAccountId: accountIdColumn('paid_out_account_id'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
