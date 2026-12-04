import type { LegalEntityId, PeriodId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { type Period, comparePeriodKindSpecificity, rowToPeriod } from '../../domain/period.js';
import { PERIOD_KINDS, type PeriodKind, type PeriodStatus, periods } from '../db/tables/periods.js';

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

type PeriodRow = typeof periods.$inferSelect;

/**
 * Insert payload for `insertPeriod`. Initial status is always 'open' —
 * the row is born open and the close/lock services advance state via
 * dedicated transitions, never via the insert path.
 */
export type PeriodInsertData = {
  tenantId: string;
  legalEntityId: LegalEntityId;
  periodKind: PeriodKind;
  startDate: Date;
  endDate: Date;
  notes: string | null;
  metadata: Record<string, unknown>;
  createdBy: string;
};

/**
 * Insert a Period row. Throws on the same-kind exclusion constraint
 * violation (`periods_no_same_kind_overlap`); callers translate via
 * `isPeriodOverlapViolation`.
 */
export async function insertPeriod(tx: TenantTx, data: PeriodInsertData): Promise<Period> {
  const inserted = await tx
    .insert(periods)
    .values({
      tenantId: data.tenantId,
      legalEntityId: data.legalEntityId,
      periodKind: data.periodKind,
      startDate: data.startDate,
      endDate: data.endDate,
      status: 'open',
      notes: data.notes,
      metadata: data.metadata,
      createdBy: data.createdBy,
    })
    .returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertPeriod: returning() yielded no row');
  }
  return rowToPeriod(row);
}

export async function findPeriodById(tx: TenantTx, id: PeriodId): Promise<Period | null> {
  const rows = await tx.select().from(periods).where(eq(periods.id, id)).limit(1);
  const row = rows[0];
  return row ? rowToPeriod(row) : null;
}

/**
 * Returns the most-specific Period (any status) containing `date` for
 * the given LegalEntity. A date can fall into a year, a quarter, and a
 * month simultaneously; the month is the canonical answer because it's
 * the tightest container.
 *
 * "Any status" — caller inspects `.status`.
 *
 * Posting does NOT use this. Its rule looks at every Period covering
 * the date, not only the most specific one, and it needs them locked;
 * see `lockPeriodsCoveringDate` and `checkPostingPeriod`.
 *
 * Specificity-aware ORDER BY uses an inline CASE so the database does
 * the ranking; no application-side sorting needed.
 */
export async function findGoverningPeriod(
  tx: TenantTx,
  legalEntityId: LegalEntityId,
  date: Date,
): Promise<Period | null> {
  const rows = await tx
    .select()
    .from(periods)
    .where(
      and(
        eq(periods.legalEntityId, legalEntityId),
        lte(periods.startDate, date),
        gte(periods.endDate, date),
      ),
    )
    .orderBy(
      sql`case ${periods.periodKind}
        when 'month' then 0
        when 'quarter' then 1
        when 'year' then 2
      end`,
    )
    .limit(1);
  const row = rows[0];
  return row ? rowToPeriod(row) : null;
}

/**
 * Every Period (any status) of the legal entity that contains `date`,
 * most specific first, each locked `FOR SHARE` until the surrounding
 * transaction ends.
 *
 * Used by posting. The shared lock is what makes "nothing is posted
 * into a closed Period" hold under concurrency: closing or locking a
 * Period updates its row and so waits for every posting in flight, and
 * a posting that arrives while a close is committing waits and then
 * reads the new status. Postings do not block each other on it.
 */
export async function lockPeriodsCoveringDate(
  tx: TenantTx,
  legalEntityId: LegalEntityId,
  date: Date,
): Promise<readonly Period[]> {
  const rows = await tx
    .select()
    .from(periods)
    .where(
      and(
        eq(periods.legalEntityId, legalEntityId),
        lte(periods.startDate, date),
        gte(periods.endDate, date),
      ),
    )
    .orderBy(
      sql`case ${periods.periodKind}
        when 'month' then 0
        when 'quarter' then 1
        when 'year' then 2
      end`,
    )
    .for('share');
  return rows.map(rowToPeriod);
}

/**
 * Returns Periods of a finer kind than `period.periodKind` whose
 * [start_date, end_date] is fully contained in `period`'s range, for
 * the same legalEntityId, that still have `status = 'open'`.
 *
 * Used by `closePeriod`'s close-order check. The contained-and-finer
 * predicate is the structural rule for "this child belongs under that
 * parent in the calendar hierarchy."
 *
 * Predicate:
 *   child.legal_entity_id = parent.legal_entity_id
 *   AND child.period_kind is finer than parent.period_kind
 *   AND child.start_date >= parent.start_date
 *   AND child.end_date   <= parent.end_date
 *   AND child.status     = 'open'
 *
 * Partial overlaps (a child whose range crosses outside the parent) are
 * NOT counted as contained — they don't block closing.
 *
 * Returns an empty array for the leaf-most kind (`month`), which has no
 * finer kinds.
 */
export async function findContainedFinerOpenPeriods(
  tx: TenantTx,
  period: Period,
): Promise<readonly Period[]> {
  const finerKinds = PERIOD_KINDS.filter(
    (k) => comparePeriodKindSpecificity(k, period.periodKind) === -1,
  );
  if (finerKinds.length === 0) {
    return [];
  }
  const rows = await tx
    .select()
    .from(periods)
    .where(
      and(
        eq(periods.legalEntityId, period.legalEntityId),
        inArray(periods.periodKind, finerKinds as PeriodKind[]),
        gte(periods.startDate, period.startDate),
        lte(periods.endDate, period.endDate),
        eq(periods.status, 'open'),
      ),
    )
    .orderBy(periods.startDate, periods.id);
  return rows.map(rowToPeriod);
}

/**
 * Filters for `listPeriods`. AND-combined per ADR 0014.
 *
 * `status` is multi-value (`IN (...)`) — comma-separated on the wire,
 * lifted to `readonly PeriodStatus[]` here. Empty array means "no status
 * filter" (the caller chose not to filter); the route layer decides
 * whether to translate an absent param to undefined or [].
 *
 * `asOfDate` returns periods containing the date (`start_date <= d <= end_date`)
 * for the active tenant — useful for "what periods cover this date?"
 * UI flows.
 *
 * No `includeInactive` — Period has no is_active. Listings show every
 * status by default.
 */
export type PeriodListFilters = {
  legalEntityId?: LegalEntityId;
  periodKind?: PeriodKind;
  status?: readonly PeriodStatus[];
  asOfDate?: Date;
};

/**
 * Cursor for forward pagination. Composite `(start_date, id)` — start
 * date is the primary natural ordering of an accounting calendar, id is
 * the disambiguator. Mirrors the AccountCursor / BankAccountCursor
 * pattern.
 */
export type PeriodCursor = {
  startDate: string;
  id: PeriodId;
};

export type PeriodPage = {
  periods: readonly Period[];
  nextCursor: PeriodCursor | null;
};

export async function listPeriods(
  tx: TenantTx,
  filters: PeriodListFilters,
  cursor: PeriodCursor | null,
  limit: number,
): Promise<PeriodPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listPeriods: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [];

  if (filters.legalEntityId !== undefined) {
    conditions.push(eq(periods.legalEntityId, filters.legalEntityId));
  }
  if (filters.periodKind !== undefined) {
    conditions.push(eq(periods.periodKind, filters.periodKind));
  }
  if (filters.status !== undefined && filters.status.length > 0) {
    conditions.push(inArray(periods.status, filters.status as PeriodStatus[]));
  }
  if (filters.asOfDate !== undefined) {
    conditions.push(lte(periods.startDate, filters.asOfDate));
    conditions.push(gte(periods.endDate, filters.asOfDate));
  }
  if (cursor !== null) {
    // Cursor compares against (start_date, id) row-value. The cursor's
    // startDate is the ISO-date string we serialized into; postgres
    // promotes the literal back to date for the comparison.
    conditions.push(
      sql`(${periods.startDate}, ${periods.id}) > (${cursor.startDate}::date, ${cursor.id})`,
    );
  }

  const rows = await tx
    .select()
    .from(periods)
    .where(and(...conditions))
    .orderBy(periods.startDate, periods.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToPeriod);

  if (!hasMore) {
    return { periods: hydrated, nextCursor: null };
  }
  const lastRow = pageRows[pageRows.length - 1];
  if (!lastRow) {
    return { periods: hydrated, nextCursor: null };
  }
  return {
    periods: hydrated,
    nextCursor: {
      startDate: dateToIsoDateString(lastRow.startDate),
      id: lastRow.id,
    },
  };
}

/**
 * Apply the `status='closed'` transition. Sets `status`, `closed_at`,
 * `closed_by`, and replaces metadata wholesale (caller has already
 * appended the new status_history entry). Single UPDATE so the columns
 * advance together.
 */
export async function updatePeriodStatusToClosed(
  tx: TenantTx,
  id: PeriodId,
  closedBy: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(periods)
    .set({
      status: 'closed',
      closedAt: sql`now()`,
      closedBy,
      metadata,
      updatedAt: sql`now()`,
    })
    .where(eq(periods.id, id));
}

/**
 * Apply the `status='locked'` transition. Sets `status`, `locked_at`,
 * `locked_by`, and replaces metadata. `closed_at` and `closed_by` are
 * untouched (locked passes through closed; the consistency CHECK
 * requires both pairs populated when locked).
 */
export async function updatePeriodStatusToLocked(
  tx: TenantTx,
  id: PeriodId,
  lockedBy: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(periods)
    .set({
      status: 'locked',
      lockedAt: sql`now()`,
      lockedBy,
      metadata,
      updatedAt: sql`now()`,
    })
    .where(eq(periods.id, id));
}

/**
 * Update `notes` only. Empty string and null are stored distinctly per
 * the design note in the Period domain type — no normalization happens
 * here.
 */
export async function updatePeriodNotesField(
  tx: TenantTx,
  id: PeriodId,
  notes: string | null,
): Promise<void> {
  await tx.update(periods).set({ notes, updatedAt: sql`now()` }).where(eq(periods.id, id));
}

/**
 * Replace `periods.metadata` wholesale. Used by the close/lock services
 * for the idempotent-with-reason path: the row is already in the target
 * status, but the operator supplied a reason; record the audit entry in
 * status_history without moving state-machine columns.
 */
export async function replacePeriodMetadata(
  tx: TenantTx,
  id: PeriodId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx.update(periods).set({ metadata, updatedAt: sql`now()` }).where(eq(periods.id, id));
}

/**
 * The constraint `periods_no_same_kind_overlap` is an EXCLUDE USING
 * gist constraint, which Postgres reports as code 23P01
 * (exclusion_violation) rather than 23505 (unique_violation). Callers
 * run insert errors through this helper to translate into a typed
 * domain error.
 */
export function isPeriodOverlapViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const record = e as Record<string, unknown>;
  return record.code === '23P01' && record.constraint_name === 'periods_no_same_kind_overlap';
}

/**
 * Format a JS `Date` as the canonical `YYYY-MM-DD` representation used
 * for date columns and cursors. Drizzle's `date(..., { mode: 'date' })`
 * driver returns Date instances at UTC midnight, so `toISOString()`
 * always begins with the wall-clock calendar date.
 */
function dateToIsoDateString(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// Re-export the helper so the HTTP serializer can use the same
// canonicalization without reimporting from this internal module.
export { dateToIsoDateString };

// Surface the row type for tests that need to construct fixtures via
// raw inserts (rare; prefer `insertPeriod` where possible).
export type { PeriodRow };
