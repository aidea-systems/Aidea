import { sql } from 'drizzle-orm';
import { text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { appSchema } from '../app-schema.js';
import { legalEntityIdColumn, partyIdColumn, partyTaxIdIdColumn } from '../branded-ids.js';
import type { PartyType } from './parties.js';
import { tenants } from './tenants.js';

/**
 * Discriminator for `party_tax_ids.kind`. Mirrors the DB CHECK constraint
 * `party_tax_ids_kind_check`. Adding a new value requires a migration plus
 * an update here — see ADR 0012.
 */
export type PartyTaxIdKind = 'oib' | 'vat' | 'other';

/**
 * Subset of `PartyType` permitted on `party_tax_ids.party_type`. Mirrors
 * the DB CHECK constraint `party_tax_ids_party_type_check`, which excludes
 * `'self'` because self-Parties cannot have tax_id rows (their OIB lives
 * on the parent LegalEntity). See migration 0005's comment block and ADR
 * 0012.
 */
export type PartyTaxIdPartyType = Exclude<PartyType, 'self'>;

/**
 * Normalized child table extracted from `parties.tax_ids` in migration
 * 0005. Carries denormalized `party_type` so the partial unique index
 * "OIB unique within a LegalEntity for non-self Parties" can be expressed
 * without a cross-table predicate (see migration 0005 header).
 */
export const partyTaxIds = appSchema.table('party_tax_ids', {
  id: partyTaxIdIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  partyId: partyIdColumn('party_id').notNull(),
  partyType: text('party_type').$type<PartyTaxIdPartyType>().notNull(),
  kind: text('kind').$type<PartyTaxIdKind>().notNull(),
  value: text('value').notNull(),
  country: text('country'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
