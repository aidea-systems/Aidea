import type { LegalEntityId, PeriodId } from '@bi/core';
import {
  PERIOD_KINDS,
  PERIOD_STATUSES,
  type PeriodKind,
  type PeriodStatus,
  type periods,
} from '../infrastructure/db/tables/periods.js';

export { PERIOD_KINDS, PERIOD_STATUSES };
export type { PeriodKind, PeriodStatus };

/**
 * Domain shape of a Period row, with closed-enum text columns parsed
 * into typed values and the brand applied to IDs. The repository's
 * row→domain mapper is the only construction site outside this file's
 * tests; downstream code receives `Period` and trusts the typed values
 * (per CLAUDE.md "Validation happens at the boundary").
 *
 * Period is the carve-out from ADR 0009: no `is_active` / `deactivatedAt`
 * columns. Lifecycle is the `status` enum (`open` → `closed` → `locked`,
 * monotonic). `closedAt` / `closedBy` are populated when status leaves
 * 'open'; `lockedAt` / `lockedBy` are populated only at the locked
 * transition. The DB-level consistency CHECKs (migration 0012) and the
 * service layer both enforce this coupling.
 *
 * `startDate` / `endDate` are calendar dates (the business day), not
 * timestamps. JS `Date` instances at UTC midnight; HTTP serializes them
 * to `YYYY-MM-DD`.
 *
 * `notes` carries empty-string and null distinctly: empty string is
 * "explicitly cleared" (an operator deliberately erased the note);
 * null is "no note." `updatePeriodNotes` does not normalize.
 *
 * `createdBy` accepts `SYSTEM_ACTOR_ID` for system-originated period
 * creation. `closedBy` / `lockedBy` follow the same convention.
 *
 * See ADR 0015 for the status-instead-of-is_active rationale.
 */
export type Period = {
  readonly id: PeriodId;
  readonly tenantId: string;
  readonly legalEntityId: LegalEntityId;
  readonly periodKind: PeriodKind;
  readonly startDate: Date;
  readonly endDate: Date;
  readonly status: PeriodStatus;
  readonly closedAt: Date | null;
  readonly closedBy: string | null;
  readonly lockedAt: Date | null;
  readonly lockedBy: string | null;
  readonly notes: string | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly createdBy: string;
};

/**
 * The exact set of fields `updatePeriodNotes` may mutate, per ADR 0013.
 * Period is far more restrictive than the active-vs-inactive entities:
 * `notes` is the *only* user-mutable field. Everything else is either
 * structural (id, tenantId, legalEntityId, periodKind, startDate,
 * endDate), state-machine controlled (status, closedAt, closedBy,
 * lockedAt, lockedBy via dedicated transitions), or audit (createdAt,
 * updatedAt, createdBy, metadata).
 *
 * `metadata` is intentionally NOT in this set. Status-history audit
 * records are written by the close/lock transitions; an arbitrary
 * metadata replace path would let callers overwrite history.
 *
 * Status transitions go through `closePeriod` and `lockPeriod`, not a
 * generic update. There is no `updatePeriod` covering "all editable
 * non-status fields" because there are no other editable fields.
 */
export type UpdatablePeriodNotesField = {
  notes: string | null;
};

/**
 * Status-history entry stored under `metadata.status_history`. Parallel
 * to `LifecycleHistoryEntry` for active/inactive entities (ADR 0013) but
 * shaped for the three-state machine: each entry records the from/to
 * status pair, who performed the transition, when, and an optional
 * operator-supplied reason.
 *
 * `event` is a derived label for the kind of transition; it's stored
 * for query convenience but is fully implied by `from` + `to`. `'create'`
 * is recorded when the row is inserted (initial status is always 'open',
 * so `from === to === 'open'` for the create entry).
 *
 * Will migrate alongside `lifecycle_history` when the dedicated audit-log
 * entity lands (existing backlog item).
 */
export type PeriodStatusHistoryEntry = {
  readonly event: 'create' | 'close' | 'lock';
  readonly from: PeriodStatus;
  readonly to: PeriodStatus;
  readonly reason: string | null;
  readonly occurredAt: string;
  readonly by: string;
};

/**
 * Closed-enum parser for the `period_kind` column. Used by the row→domain
 * mapper. Failure throws — by ADR 0014, closed-enum violations from the DB
 * are programmer errors (the CHECK should have caught them).
 */
export function parsePeriodKind(raw: unknown): PeriodKind {
  if (typeof raw !== 'string' || !PERIOD_KINDS.includes(raw as PeriodKind)) {
    throw new Error(
      `Period.period_kind: expected one of ${PERIOD_KINDS.join('|')}, got ${JSON.stringify(raw)}`,
    );
  }
  return raw as PeriodKind;
}

/**
 * Closed-enum parser for the `status` column. Used by the row→domain
 * mapper. Failure throws — see `parsePeriodKind`.
 */
export function parsePeriodStatus(raw: unknown): PeriodStatus {
  if (typeof raw !== 'string' || !PERIOD_STATUSES.includes(raw as PeriodStatus)) {
    throw new Error(
      `Period.status: expected one of ${PERIOD_STATUSES.join('|')}, got ${JSON.stringify(raw)}`,
    );
  }
  return raw as PeriodStatus;
}

/**
 * Most-specific-wins ordering for period kinds. Returns -1 if `a` is more
 * specific than `b`, 1 if `b` is more specific, 0 if equal. Specificity:
 * month (most specific) < quarter < year (least specific).
 *
 * Used by `findGoverningPeriod` to surface the most-specific period
 * containing a date (a date can fall into a year, a quarter, and a month
 * simultaneously; the month is the canonical answer because it's the
 * tightest container).
 *
 * Also used by `findContainedFinerOpenPeriods` to determine which
 * candidate periods are "finer" than a given period (a year contains
 * months and quarters; a quarter contains only months).
 *
 * The exhaustive switch produces a TS compile error if a future
 * `PeriodKind` value is added without updating the rank.
 */
export function comparePeriodKindSpecificity(a: PeriodKind, b: PeriodKind): -1 | 0 | 1 {
  const rankA = periodKindSpecificityRank(a);
  const rankB = periodKindSpecificityRank(b);
  if (rankA < rankB) return -1;
  if (rankA > rankB) return 1;
  return 0;
}

function periodKindSpecificityRank(kind: PeriodKind): number {
  switch (kind) {
    case 'month':
      return 0;
    case 'quarter':
      return 1;
    case 'year':
      return 2;
    default: {
      const exhaustive: never = kind;
      throw new Error(`comparePeriodKindSpecificity: unhandled PeriodKind ${String(exhaustive)}`);
    }
  }
}

/**
 * Pure helper: returns a new `metadata` object with the given status-history
 * entry appended to `metadata.status_history`. Mirrors
 * `buildMetadataWithLifecycleEntry` for the lifecycle-history field, but
 * uses a different jsonb key (`status_history`) so a future audit-log
 * migration can drain Period and lifecycle entities separately.
 *
 * Read-modify-write in JS keeps the close/lock services free of
 * jsonb-concat SQL fragments and consistent with ADR 0013's
 * replace-not-merge rule for jsonb writes.
 */
export function buildMetadataWithStatusHistory(
  metadata: Record<string, unknown>,
  entry: PeriodStatusHistoryEntry,
): Record<string, unknown> {
  const existing = metadata.status_history;
  const history = Array.isArray(existing) ? existing : [];
  return { ...metadata, status_history: [...history, entry] };
}

/**
 * Row → domain mapper. Drizzle's branded customType.fromDriver brands
 * the IDs (`id`, `legalEntityId`); we still need to:
 *   - Parse `period_kind` and `status` text columns into the typed
 *     unions. Failure throws — DB CHECK invariant.
 *   - Cast `metadata` to `Record<string, unknown>` (no shape parsing,
 *     same convention as other entities).
 *
 * `start_date` and `end_date` arrive as `Date` from Drizzle's
 * `date(..., { mode: 'date' })` driver. Pass through as-is.
 */
export function rowToPeriod(row: typeof periods.$inferSelect): Period {
  return {
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    periodKind: parsePeriodKind(row.periodKind),
    startDate: row.startDate,
    endDate: row.endDate,
    status: parsePeriodStatus(row.status),
    closedAt: row.closedAt,
    closedBy: row.closedBy,
    lockedAt: row.lockedAt,
    lockedBy: row.lockedBy,
    notes: row.notes,
    metadata: row.metadata as Record<string, unknown>,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdBy: row.createdBy,
  };
}
