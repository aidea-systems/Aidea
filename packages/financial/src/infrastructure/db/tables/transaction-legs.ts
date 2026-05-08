import { sql } from 'drizzle-orm';
import { bigint, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { appSchema } from '../app-schema.js';
import {
  accountIdColumn,
  bankAccountIdColumn,
  legalEntityIdColumn,
  partyIdColumn,
  transactionIdColumn,
  transactionLegIdColumn,
} from '../branded-ids.js';
import { tenants } from './tenants.js';

/**
 * Closed enum values for `transaction_legs.direction`. Single source of
 * truth for the debit/credit discriminator at the application layer;
 * mirrored by the DB CHECK `transaction_legs_direction_check`
 * (migration 0015). Re-exported by
 * `@bi/financial/domain/transaction-leg.ts`.
 *
 * The set is fundamental to double-entry accounting; addition is highly
 * unlikely. If a new direction were ever needed, the balance trigger
 * function (which filters on `direction = 'debit'` / `'credit'` in its
 * sum-aggregate FILTER clauses) must be updated as part of the same
 * migration. See migration 0015 inline rationale.
 */
export const LEG_DIRECTIONS = ['debit', 'credit'] as const;
export type LegDirection = (typeof LEG_DIRECTIONS)[number];

/**
 * `app.transaction_legs` — one side of a Transaction (a debit or
 * credit against one Account). Posted-immutable per ADR 0009 carve-out;
 * no is_active. The balance invariant (sum of debits = sum of credits
 * within a Transaction) is enforced by a DEFERRABLE INITIALLY DEFERRED
 * constraint trigger that fires at COMMIT — see migration 0015.
 *
 * `tenant_id` is denormalized onto this table (rather than inherited
 * via the parent Transaction). Standard tenant_id-leading composite
 * indexes per CLAUDE.md; RLS uses the standard tenant clause shape (no
 * subquery against the parent). The cross-row "leg's tenant matches
 * parent's tenant" invariant is enforced by RLS WITH CHECK + service-
 * layer discipline (writes happen inside withTenantTx where the GUC
 * matches the parent's tenant_id).
 *
 * `legal_entity_id` is also denormalized — required by every composite
 * FK out of this table (parent transaction, account, party, bank_account).
 * The composite parent FK on `(transaction_id, legal_entity_id) →
 * transactions(id, legal_entity_id)` enforces the same-LE invariant.
 *
 * `amount` is bigint minor units, always positive. Sign-via-direction.
 * The DB CHECK `transaction_legs_amount_positive_check` enforces this.
 *
 * `cash_register_id` is currently un-FK'd: the CashRegister entity
 * doesn't exist yet. When it lands, a future migration adds the FK.
 * See backlog.
 *
 * `tags` is the LOB-module integration point. Module-owned namespaces
 * (e.g., `'coffee_shop.shop_id'`, `'construction.project_id'`) prevent
 * collisions. The financial core is deliberately ignorant of tag
 * semantics. GIN-indexed for `@>` predicate queries.
 *
 * `description` is a per-leg optional free-text annotation per the
 * domain model.
 */
export const transactionLegs = appSchema.table('transaction_legs', {
  id: transactionLegIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  transactionId: transactionIdColumn('transaction_id').notNull(),
  lineNumber: integer('line_number').notNull(),
  accountId: accountIdColumn('account_id').notNull(),
  direction: text('direction').$type<LegDirection>().notNull(),
  amount: bigint('amount', { mode: 'bigint' }).notNull(),
  partyId: partyIdColumn('party_id'),
  bankAccountId: bankAccountIdColumn('bank_account_id'),
  // Un-branded until CashRegister entity lands; the column is plain uuid
  // with no FK. Domain type carries it as `string | null`.
  cashRegisterId: uuid('cash_register_id'),
  tags: jsonb('tags').notNull().default(sql`'{}'::jsonb`),
  description: text('description'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
