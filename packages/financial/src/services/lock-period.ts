import { type PeriodId, type Result, err, getCurrentTenantContext, ok } from '@bi/core';
import {
  type Period,
  type PeriodStatusHistoryEntry,
  buildMetadataWithStatusHistory,
} from '../domain/period.js';
import type { Database } from '../infrastructure/db/client.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  findPeriodById,
  replacePeriodMetadata,
  updatePeriodStatusToLocked,
} from '../infrastructure/repositories/period-repository.js';

export type LockPeriodError =
  | { kind: 'PeriodNotFound'; id: PeriodId }
  | { kind: 'CannotLockOpenPeriod'; id: PeriodId };

/**
 * Lock a Period. Idempotent.
 *
 * State machine:
 *   - status='open'   → CannotLockOpenPeriod. Lock is the second step
 *                       after close; operators must close before locking.
 *                       This makes the close vs lock distinction meaningful
 *                       (closed periods can be authorized for late posts;
 *                       locked periods cannot).
 *   - status='closed' → status='locked', locked_at = now(), locked_by = ctx.userId.
 *   - status='locked' → no-op for state columns.
 *
 * Idempotency-with-reason: when called on an already-locked period with
 * a `reason` argument, the service appends a no-op status_history entry
 * (event 'lock', from === to, the operator's intent recorded) but does
 * NOT issue an UPDATE that moves state-machine columns. Without `reason`,
 * it's a true no-op.
 *
 * No reopen path in 1.5; backlogged for Phase 6 alongside closing-entries
 * reversal semantics. See ADR 0015.
 */
export async function lockPeriod(
  db: Database,
  id: PeriodId,
  reason?: string,
): Promise<Result<Period, LockPeriodError>> {
  type Outcome = Result<Period, LockPeriodError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const period = await findPeriodById(tx, id);
    if (period === null) {
      return err({ kind: 'PeriodNotFound', id });
    }

    const ctx = getCurrentTenantContext();
    const reasonValue: string | null = reason ?? null;

    if (period.status === 'open') {
      return err({ kind: 'CannotLockOpenPeriod', id });
    }

    if (period.status === 'locked') {
      if (reasonValue === null) {
        return ok(period);
      }
      const historyEntry: PeriodStatusHistoryEntry = {
        event: 'lock',
        from: 'locked',
        to: 'locked',
        reason: reasonValue,
        occurredAt: new Date().toISOString(),
        by: ctx.userId,
      };
      const newMetadata = buildMetadataWithStatusHistory(period.metadata, historyEntry);
      await replacePeriodMetadata(tx, id, newMetadata);
      const refreshed = await findPeriodById(tx, id);
      if (refreshed === null) {
        throw new Error(`lockPeriod: period ${id} disappeared mid-transaction`);
      }
      return ok(refreshed);
    }

    // status === 'closed' — perform the transition.
    const historyEntry: PeriodStatusHistoryEntry = {
      event: 'lock',
      from: 'closed',
      to: 'locked',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
      by: ctx.userId,
    };
    const newMetadata = buildMetadataWithStatusHistory(period.metadata, historyEntry);
    await updatePeriodStatusToLocked(tx, id, ctx.userId, newMetadata);

    const refreshed = await findPeriodById(tx, id);
    if (refreshed === null) {
      throw new Error(`lockPeriod: period ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
