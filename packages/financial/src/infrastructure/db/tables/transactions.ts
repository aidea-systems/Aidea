import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { date, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { legalEntityIdColumn, transactionIdColumn } from '../branded-ids.js';

/**
 * Closed enum values for `transactions.status`. Single source of truth
 * for the lifecycle discriminator at the application layer; mirrored by
 * the DB CHECK `transactions_status_check` (migration 0015). Re-exported
 * by `@bi/financial/domain/transaction.ts` for downstream consumers.
 *
 * Phase 2 ships `('posted', 'reversed')` only — every Transaction is
 * posted at create-time. `'draft'` is reserved-future per the CHECK
 * comment block; adding it requires the full ADR 0012 migration-coupling
 * dance plus updating `transactions_posted_at_consistency_check`. See
 * backlog "Transaction draft status (deferred)".
 */
export const TRANSACTION_STATUSES = ['posted', 'reversed'] as const;
export type TransactionStatus = (typeof TRANSACTION_STATUSES)[number];

/**
 * Closed enum values for `transactions.source_kind`. Single source of
 * truth for the cause discriminator at the application layer; mirrored
 * by the DB CHECK `transactions_source_kind_check` (migration 0015,
 * recreated by 0019). The set ships whole (matching the Currency
 * precedent: declare the closed set once even though some values aren't
 * yet reachable because the originating entities — Invoice, Payment —
 * don't exist yet).
 *
 * Currently reachable: `'adjustment'`, `'opening_balance'`, `'system'`,
 * `'reversal'`, and `'module_document'` (migration 0019): the one kind
 * every operational module uses for a posting caused by one of its own
 * documents, named by `source_module` and `source_id` (ADR 0022). The
 * remaining six land alongside their originating entities.
 *
 * Adding a new value (per ADR 0012) requires updating both the DB CHECK
 * and the consistency CHECK that gates `'reversal'`
 * (`transactions_reversal_source_kind_consistency_check`).
 */
export const SOURCE_KINDS = [
  'invoice_issued',
  'invoice_received',
  'payment_received',
  'payment_sent',
  'adjustment',
  'opening_balance',
  'period_close',
  'fx_revaluation',
  'reversal',
  'system',
  'module_document',
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/**
 * `app.transactions` — the atomic, immutable, balanced ledger entity
 * (ADR 0002). Carve-out from ADR 0009: posted Transactions are
 * immutable; reversal is the supported correction mechanism (a
 * balanced opposite-direction Transaction pointing back via
 * `reverses_transaction_id`).
 *
 * `transaction_number` is the per-LE-per-year sequential identifier
 * (e.g., "2026-001247" formatted at the application layer from
 * `(year_of_effective_date, transaction_number)`). Assignment uses an
 * advisory transaction lock — see ADR 0016.
 *
 * `year_of_effective_date` is a STORED generated column. Postgres
 * computes it from `effective_date`; INSERT/UPDATE cannot specify it
 * directly. Drizzle 0.36's `generatedAlwaysAs` API surfaces the typing
 * for SELECT round-trips.
 *
 * `currency` is plain `text()` (not branded): the closed Currency set
 * is enforced by the DB CHECK, and the row→domain mapper parses the
 * column via `parseCurrency` per ADR 0014. Same convention as
 * `legal_entities.default_currency` and `accounts.currency`.
 *
 * `source_kind` and `status` use `$type<...>()` because they're
 * application-defined closed enums (not @bi/core values). Mirrors the
 * Period precedent for `period_kind` / `status`.
 *
 * `source_id` is a polymorphic UUID with no FK by design; interpretation
 * depends on `source_kind`. See migration 0015 inline rationale.
 *
 * `reverses_transaction_id` and `reversed_by_transaction_id` are
 * mutually-exclusive nullable self-FKs (composite, same-LE invariant
 * enforced at the DB layer). Read the migration's reversal CHECK comment
 * blocks before changing.
 *
 * `created_by` is non-null; accepts SYSTEM_ACTOR_ID for system-
 * originated postings (mirrors periods.created_by /
 * source_records.created_by). No FK; see migration 0015 inline
 * rationale.
 */
export const transactions = appSchema.table('transactions', {
  id: transactionIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  transactionNumber: integer('transaction_number').notNull(),
  effectiveDate: date('effective_date', { mode: 'date' }).notNull(),
  yearOfEffectiveDate: integer('year_of_effective_date')
    .notNull()
    .generatedAlwaysAs(sql`extract(year from effective_date)::int`),
  postedAt: timestamp('posted_at', { withTimezone: true }).notNull().defaultNow(),
  currency: text('currency').notNull(),
  description: text('description'),
  sourceKind: text('source_kind').$type<SourceKind>().notNull(),
  // Set if and only if source_kind is 'module_document'
  // (transactions_module_document_source_check, migration 0019).
  sourceModule: text('source_module'),
  sourceId: uuid('source_id'),
  status: text('status').$type<TransactionStatus>().notNull().default('posted'),
  reversesTransactionId: transactionIdColumn('reverses_transaction_id'),
  reversedByTransactionId: transactionIdColumn('reversed_by_transaction_id'),
  metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid('created_by').notNull(),
});
