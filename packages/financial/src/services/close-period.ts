import { type PeriodId, type Result, err, getCurrentTenantContext, ok } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type Period,
  type PeriodStatusHistoryEntry,
  buildMetadataWithStatusHistory,
} from '../domain/period.js';
import {
  findContainedFinerOpenPeriods,
  findPeriodById,
  replacePeriodMetadata,
  updatePeriodStatusToClosed,
} from '../infrastructure/repositories/period-repository.js';

/**
 * How many days must pass after a Period's last day before it can be
 * closed: a Period that ends on 31 January can be closed from
 * 2 February.
 *
 * It exists so that a sale is never refused by bookkeeping. An
 * operational module dates its postings with a business day, which can
 * be the day before the calendar day (a night club's sale at 02:00),
 * and a posting into a closed Period is refused. With this margin the
 * Periods of any business day that is still running are still open.
 *
 * Two days are enough for business units whose local time is at or
 * ahead of UTC, because "today" below is the UTC date. West of UTC the
 * local date can be a day behind it, and the margin would need a third
 * day (see docs/backlog.md).
 */
export const PERIOD_CLOSE_MARGIN_DAYS = 2;

/** What `closePeriod` needs from outside: the current time. */
export type ClosePeriodDeps = {
  clock: () => Date;
};

export type ClosePeriodError =
  | { kind: 'PeriodNotFound'; id: PeriodId }
  | {
      kind: 'CannotClosePeriodWithOpenSubperiods';
      id: PeriodId;
      offendingPeriods: readonly PeriodId[];
    }
  | {
      /** The Period has not ended long enough ago. Both dates are calendar dates (UTC midnight). */
      kind: 'PeriodNotYetClosable';
      id: PeriodId;
      endDate: Date;
      closableFrom: Date;
    };

/**
 * Close a Period. Idempotent.
 *
 * State machine:
 *   - status='open'   → status='closed', closed_at = now(), closed_by = ctx.userId.
 *   - status='closed' → no-op for state columns; status_history may grow.
 *   - status='locked' → no-op for state columns; locked is past closed
 *                       in the lifecycle, so a second close is meaningless.
 *
 * Idempotency-with-reason: when called on an already-closed or locked
 * period with a `reason` argument, the service appends a no-op
 * status_history entry (event 'close', from === to, the operator's
 * intent recorded) but does NOT issue an UPDATE that moves
 * state-machine columns. Without `reason`, it's a true no-op (no UPDATE
 * issued, `updated_at` preserved).
 *
 * Close-order check: closing an `open` Period is rejected if any
 * fully-contained finer-kind Period is still `open`. Operator must
 * close the children first. Returns `CannotClosePeriodWithOpenSubperiods`
 * carrying the offending period IDs. Service-layer enforcement; a DB
 * trigger for defense-in-depth is on the backlog.
 *
 * Not-before check: closing an `open` Period is rejected with
 * `PeriodNotYetClosable` until `PERIOD_CLOSE_MARGIN_DAYS` days after its
 * last day, judged by the UTC date of `deps.clock()`. It is checked
 * before the close-order check, so the answer for a Period that is too
 * young does not depend on its children. The idempotent paths above are
 * not affected: a Period that is already closed stays closed.
 */
export async function closePeriod(
  db: Database,
  deps: ClosePeriodDeps,
  id: PeriodId,
  reason?: string,
): Promise<Result<Period, ClosePeriodError>> {
  type Outcome = Result<Period, ClosePeriodError>;
  const now = deps.clock();
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const period = await findPeriodById(tx, id);
    if (period === null) {
      return err({ kind: 'PeriodNotFound', id });
    }

    const ctx = getCurrentTenantContext();
    const reasonValue: string | null = reason ?? null;

    if (period.status !== 'open') {
      // Already closed or locked. No state change. Optionally record
      // the audit attempt under status_history.
      if (reasonValue === null) {
        return ok(period);
      }
      const historyEntry: PeriodStatusHistoryEntry = {
        event: 'close',
        from: period.status,
        to: period.status,
        reason: reasonValue,
        occurredAt: now.toISOString(),
        by: ctx.userId,
      };
      const newMetadata = buildMetadataWithStatusHistory(period.metadata, historyEntry);
      await replacePeriodMetadata(tx, id, newMetadata);
      const refreshed = await findPeriodById(tx, id);
      if (refreshed === null) {
        throw new Error(`closePeriod: period ${id} disappeared mid-transaction`);
      }
      return ok(refreshed);
    }

    // Status is open. First: has it ended long enough ago?
    const closableFrom = new Date(
      Date.UTC(
        period.endDate.getUTCFullYear(),
        period.endDate.getUTCMonth(),
        period.endDate.getUTCDate() + PERIOD_CLOSE_MARGIN_DAYS,
      ),
    );
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    if (today < closableFrom.getTime()) {
      return err({ kind: 'PeriodNotYetClosable', id, endDate: period.endDate, closableFrom });
    }

    // Then the close-order check.
    const offending = await findContainedFinerOpenPeriods(tx, period);
    if (offending.length > 0) {
      return err({
        kind: 'CannotClosePeriodWithOpenSubperiods',
        id,
        offendingPeriods: offending.map((p) => p.id),
      });
    }

    const historyEntry: PeriodStatusHistoryEntry = {
      event: 'close',
      from: 'open',
      to: 'closed',
      reason: reasonValue,
      occurredAt: now.toISOString(),
      by: ctx.userId,
    };
    const newMetadata = buildMetadataWithStatusHistory(period.metadata, historyEntry);
    await updatePeriodStatusToClosed(tx, id, ctx.userId, newMetadata);

    const refreshed = await findPeriodById(tx, id);
    if (refreshed === null) {
      throw new Error(`closePeriod: period ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
