import { sql } from 'drizzle-orm';
import { bigint, boolean, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { appSchema } from '../app-schema.js';
import {
  accountIdColumn,
  bankAccountIdColumn,
  legalEntityIdColumn,
  partyIdColumn,
} from '../branded-ids.js';
import { tenants } from './tenants.js';

/**
 * `app.bank_accounts` — our own bank accounts (where money sits). Distinct
 * from the `BankAccountInfo` jsonb on `app.parties` (counterparty info for
 * outgoing payments). See migration 0011 for the cross-row invariants:
 *
 *   - `(legal_entity_id, party_id) → parties(legal_entity_id, id)`
 *   - `(legal_entity_id, linked_account_id) → accounts(legal_entity_id, id) match simple`
 *
 * Both composite FKs are declared at the SQL layer; Drizzle's
 * `.references()` would either lose the same-LegalEntity invariant
 * (single-column FK) or require awkward table-level helpers. The
 * migration is the source of truth for FK existence; Drizzle doesn't
 * need it for queries.
 *
 * `currency` is plain `text()`: the closed Currency set is enforced by
 * the DB CHECK, and the row→domain mapper parses the column via
 * `parseCurrencyFromDb` per ADR 0014. Same convention as
 * `legal_entities.default_currency` and `accounts.currency`.
 *
 * `iban` is plain `text()`: the structural Iban brand is enforced by
 * the row→domain mapper (`parseIban`); a malformed value in the DB is a
 * programmer error / constraint regression and the mapper throws. The
 * Drizzle column type stays `text` because IBAN is a value type with
 * its own validation rules, not a UUID-shaped branded ID.
 *
 * `opening_balance` is `bigint` minor units. Negative values are
 * permitted (overdraft accounts).
 */
export const bankAccounts = appSchema.table('bank_accounts', {
  id: bankAccountIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  partyId: partyIdColumn('party_id').notNull(),
  iban: text('iban').notNull(),
  swift: text('swift'),
  bankName: text('bank_name').notNull(),
  currency: text('currency').notNull(),
  linkedAccountId: accountIdColumn('linked_account_id'),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  adapterConfig: jsonb('adapter_config').notNull().default(sql`'{}'::jsonb`),
  // mode: 'bigint' makes Drizzle return JS bigint (not number) and accept
  // bigint on insert/update. Required because opening_balance can exceed
  // Number.MAX_SAFE_INTEGER once large multi-currency totals enter Phase 2.
  openingBalance: bigint('opening_balance', { mode: 'bigint' }).notNull().default(0n),
  metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
