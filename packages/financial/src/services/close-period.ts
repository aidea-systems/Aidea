import { type PeriodId, type Result, err, getCurrentTenantContext, ok } from '@bi/core';
import {
  type Period,
  type PeriodStatusHistoryEntry,
  buildMetadataWithStatusHistory,
} from '../domain/period.js';
import type { Database } from '../infrastructure/db/client.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  findContainedFinerOpenPeriods,
  findPeriodById,
  replacePeriodMetadata,
  updatePeriodStatusToClosed,
} from '../infrastructure/repositories/period-repository.js';

export type ClosePeriodError =
  | { kind: 'PeriodNotFound'; id: PeriodId }
  | {
      kind: 'CannotClosePeriodWithOpenSubperiods';
      id: PeriodId;
      offendingPeriods: readonly PeriodId[];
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
 */
export async function closePeriod(
  db: Database,
  id: PeriodId,
  reason?: string,
): Promise<Result<Period, ClosePeriodError>> {
  type Outcome = Result<Period, ClosePeriodError>;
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
        occurredAt: new Date().toISOString(),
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

    // Status is open — run the close-order check.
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
      occurredAt: new Date().toISOString(),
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
