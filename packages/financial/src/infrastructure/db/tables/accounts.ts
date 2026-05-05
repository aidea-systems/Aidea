import { sql } from 'drizzle-orm';
import { boolean, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { appSchema } from '../app-schema.js';
import { accountIdColumn, legalEntityIdColumn } from '../branded-ids.js';
import { tenants } from './tenants.js';

/**
 * Discriminator for `accounts.account_type`. Mirrors the DB CHECK
 * `accounts_account_type_check`. Adding a new value requires a migration
 * plus an update here AND in the cross-field coupling CHECK
 * (`accounts_type_balance_coupling_check`). See ADR 0012 and migration
 * 0007's header.
 */
export type AccountType = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';

/**
 * Discriminator for `accounts.normal_balance`. Mirrors the DB CHECK
 * `accounts_normal_balance_check`. Coupled with `account_type` via
 * `accounts_type_balance_coupling_check`; the application derives this
 * value from `accountType` via `normalBalanceFor` rather than accepting it
 * as input. See ADR 0012.
 */
export type NormalBalance = 'debit' | 'credit';

/**
 * `parent_id` is a self-FK with the cross-row "parent must share
 * legal_entity_id" invariant. The composite FK is declared at the SQL
 * layer (migration 0007) as
 * `(parent_id, legal_entity_id) → (id, legal_entity_id)`; declaring it
 * via Drizzle's `.references()` would either be expressed as a single-
 * column FK (which loses the same-LegalEntity invariant) or require
 * Drizzle's table-level composite FK helpers (awkward for a self-
 * reference and not idiomatic). The migration is the source of truth
 * for FK existence; Drizzle doesn't need it for queries.
 *
 * `currency` is plain `text()` (not `$type<Currency | null>()`): the
 * closed Currency set is enforced by the DB CHECK, and the row→domain
 * mapper parses the column via `parseCurrency` per ADR 0014. Same
 * convention as `legal_entities.default_currency`.
 */
export const accounts = appSchema.table('accounts', {
  id: accountIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  parentId: accountIdColumn('parent_id'),
  accountType: text('account_type').$type<AccountType>().notNull(),
  normalBalance: text('normal_balance').$type<NormalBalance>().notNull(),
  isPostable: boolean('is_postable').notNull().default(true),
  currency: text('currency'),
  description: text('description'),
  metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
