import { sql } from 'drizzle-orm';
import { boolean, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { appSchema } from '../app-schema.js';
import { legalEntityIdColumn, partyIdColumn } from '../branded-ids.js';
import { tenants } from './tenants.js';

/** Shape of `legal_entities.vat_id` when set. The column is nullable. */
export type LegalEntityVatId = { country: string; value: string };

/** Shape of `legal_entities.fiscal_year_start`. */
export type LegalEntityFiscalYearStart = { month: number; day: number };

/**
 * The bidirectional FK between `legal_entities.base_party_id` and
 * `parties.id` is intentionally NOT declared via Drizzle's `.references()`
 * — declaring it would create a TS import cycle with `parties.ts`. The
 * constraint exists in the migration (`legal_entities_base_party_fk`,
 * deferrable initially deferred) and is enforced at the DB layer; Drizzle
 * doesn't need it for queries.
 */
export const legalEntities = appSchema.table('legal_entities', {
  id: legalEntityIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  name: text('name').notNull(),
  oib: text('oib').notNull(),
  vatId: jsonb('vat_id').$type<LegalEntityVatId>(),
  fiscalYearStart: jsonb('fiscal_year_start')
    .$type<LegalEntityFiscalYearStart>()
    .notNull()
    .default(sql`'{"month": 1, "day": 1}'::jsonb`),
  // `default_currency` is `text` + parsed via `parseCurrency` at the
  // row→domain boundary. The closed Currency set is enforced by the DB
  // CHECK; the brand applies at parse time. See ADR 0012 / CLAUDE.md
  // ("closed-enum string columns convention").
  defaultCurrency: text('default_currency').notNull().default('EUR'),
  basePartyId: partyIdColumn('base_party_id').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
