import { sql } from 'drizzle-orm';
import { date, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { appSchema } from '../app-schema.js';
import { legalEntityIdColumn, periodIdColumn } from '../branded-ids.js';
import { tenants } from './tenants.js';

/**
 * Closed enum values for `periods.period_kind`. Single source of truth
 * for the kind discriminator at the application layer; mirrored by the
 * DB CHECK `periods_kind_check` (migration 0012). Re-exported by
 * `@bi/financial/domain/period.ts` for downstream consumers.
 *
 * Adding a new period_kind requires the full ADR 0012 migration-coupling
 * dance documented inline in 0012_periods.sql. Notably:
 *   - `comparePeriodKindSpecificity` (in domain/period.ts) must position
 *     the new kind in the most-specific-wins ordering.
 *   - The close-order tests must be re-run; a new specificity slot may
 *     change `findContainedFinerOpenPeriods` semantics.
 */
export const PERIOD_KINDS = ['month', 'quarter', 'year'] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];

/**
 * Closed enum values for `periods.status`. Single source of truth for
 * the lifecycle discriminator at the application layer; mirrored by the
 * DB CHECK `periods_status_check` and coupled to the consistency CHECKs
 * `periods_closed_consistency_check` and `periods_locked_consistency_check`
 * (migration 0012).
 *
 * Strictly monotonic transitions in 1.5: open → closed → locked. No
 * reopen path; `reopenPeriod` is on the Phase 6 backlog. See ADR 0015.
 */
export const PERIOD_STATUSES = ['open', 'closed', 'locked'] as const;
export type PeriodStatus = (typeof PERIOD_STATUSES)[number];

/**
 * `app.periods` — accounting period entity. Uses status (not is_active)
 * as the lifecycle column per ADR 0015; carve-out from ADR 0009.
 *
 * `start_date` / `end_date` are calendar dates (the business day), not
 * timestamps. Drizzle's `date(..., { mode: 'date' })` returns JS `Date`
 * with the time component at UTC midnight; the row→domain mapper passes
 * those through and the HTTP serializer truncates to `YYYY-MM-DD`.
 *
 * `closed_at` / `locked_at` are full timestamptz — they're moments, not
 * days.
 *
 * `closed_by` / `locked_by` are nullable uuid; the DB-level consistency
 * CHECKs (migration 0012) enforce that they're non-null when the
 * corresponding *_at is non-null. The service layer maintains the
 * coupling on the write path.
 *
 * `created_by` is non-null and accepts `SYSTEM_ACTOR_ID` for system-
 * originated period creation. No FK; see migration 0012 inline rationale.
 */
export const periods = appSchema.table('periods', {
  id: periodIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  periodKind: text('period_kind').$type<PeriodKind>().notNull(),
  startDate: date('start_date', { mode: 'date' }).notNull(),
  endDate: date('end_date', { mode: 'date' }).notNull(),
  status: text('status').$type<PeriodStatus>().notNull().default('open'),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedBy: uuid('closed_by'),
  lockedAt: timestamp('locked_at', { withTimezone: true }),
  lockedBy: uuid('locked_by'),
  notes: text('notes'),
  metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid('created_by').notNull(),
});
