import { sql } from 'drizzle-orm';
import { boolean, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { appSchema } from '../app-schema.js';
import { legalEntityIdColumn, partyIdColumn } from '../branded-ids.js';
import { tenants } from './tenants.js';

/**
 * Discriminator for `parties.type`. Mirrors the DB CHECK constraint
 * `parties_type_check`. Adding a new value requires a migration plus
 * an update here — see ADR 0012.
 */
export type PartyType = 'company' | 'individual' | 'government' | 'self';

/** Shape of `parties.relationships`. */
export type PartyRelationships = {
  is_customer: boolean;
  is_supplier: boolean;
  is_employee: boolean;
  is_tax_authority: boolean;
  is_bank: boolean;
  is_self: boolean;
};

/**
 * `tax_ids` was extracted from this table into a normalized `party_tax_ids`
 * child table in migration 0005 — see ADR 0013 for the migration safety
 * pattern. `addresses`, `bank_accounts`, `contacts`, and `metadata` remain
 * as opaque jsonb here for now; concrete domain shapes are introduced in
 * Session 1.2a's domain layer (no schema change).
 *
 * The bidirectional FK between `parties.legal_entity_id` and
 * `legal_entities.id` is intentionally NOT declared via Drizzle's
 * `.references()`; see `legal-entities.ts` for the cycle-avoidance note.
 */
export const parties = appSchema.table('parties', {
  id: partyIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  type: text('type').$type<PartyType>().notNull(),
  legalName: text('legal_name').notNull(),
  displayName: text('display_name').notNull(),
  addresses: jsonb('addresses').notNull().default(sql`'[]'::jsonb`),
  bankAccounts: jsonb('bank_accounts').notNull().default(sql`'[]'::jsonb`),
  contacts: jsonb('contacts').notNull().default(sql`'[]'::jsonb`),
  relationships: jsonb('relationships')
    .$type<PartyRelationships>()
    .notNull()
    .default(
      sql`'{"is_customer": false, "is_supplier": false, "is_employee": false, "is_tax_authority": false, "is_bank": false, "is_self": false}'::jsonb`,
    ),
  metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
