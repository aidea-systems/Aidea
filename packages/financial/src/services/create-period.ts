import { type LegalEntityId, type Result, err, getCurrentTenantContext, ok } from '@bi/core';
import {
  type Period,
  type PeriodStatusHistoryEntry,
  buildMetadataWithStatusHistory,
} from '../domain/period.js';
import type { Database } from '../infrastructure/db/client.js';
import type { PeriodKind } from '../infrastructure/db/tables/periods.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import { findLegalEntityById } from '../infrastructure/repositories/legal-entity-repository.js';
import {
  insertPeriod,
  isPeriodOverlapViolation,
} from '../infrastructure/repositories/period-repository.js';

/**
 * Input for creating a Period. The row is born `status='open'`; lifecycle
 * advances via `closePeriod` and `lockPeriod`.
 *
 * `notes` is optional. The DB stores empty-string and null distinctly
 * (operator who explicitly clears the note vs no note ever set), so the
 * pass-through is faithful.
 *
 * `metadata` is optional and replaces (not merges) into the row.
 * Initial `status_history` "create" entry is appended by this service
 * regardless of what callers supply, so `metadata.status_history` from
 * the caller is silently overwritten — pass an empty object or omit
 * unless you have a deliberate reason.
 */
export type CreatePeriodInput = {
  legalEntityId: LegalEntityId;
  periodKind: PeriodKind;
  startDate: Date;
  endDate: Date;
  notes?: string | null;
  metadata?: Record<string, unknown>;
};

export type CreatePeriodError =
  | { kind: 'LegalEntityNotFound'; legalEntityId: LegalEntityId }
  | { kind: 'InvalidDateRange'; startDate: Date; endDate: Date }
  | {
      kind: 'PeriodOverlap';
      legalEntityId: LegalEntityId;
      periodKind: PeriodKind;
      startDate: Date;
      endDate: Date;
    };

/**
 * Sole sanctioned entry point for creating Periods. Flow:
 *
 *   1. Verify the parent LegalEntity exists and is active. Inactive LE
 *      surfaces as `LegalEntityNotFound` per the existence-leak hardening
 *      pattern (ADR 0010 spirit).
 *   2. Check `startDate <= endDate` at the application layer so the
 *      InvalidDateRange error has a clean shape rather than surfacing as
 *      the DB CHECK violation `periods_date_order_check`. (The CHECK is
 *      still the schema-layer backstop.)
 *   3. Insert the row with `status='open'` and an initial
 *      `metadata.status_history` "create" entry recording the actor.
 *   4. Translate `periods_no_same_kind_overlap` exclusion violations to
 *      `PeriodOverlap`; rethrow anything else.
 *
 * `created_by` is taken from the active TenantContext — typically the
 * authenticated user; for system-originated creation (seed,
 * scheduled-close jobs), the context will carry `SYSTEM_ACTOR_ID`.
 */
export async function createPeriod(
  db: Database,
  input: CreatePeriodInput,
): Promise<Result<Period, CreatePeriodError>> {
  if (input.startDate > input.endDate) {
    return err({
      kind: 'InvalidDateRange',
      startDate: input.startDate,
      endDate: input.endDate,
    });
  }
  try {
    type Outcome = Result<Period, CreatePeriodError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const legalEntity = await findLegalEntityById(tx, input.legalEntityId);
      if (legalEntity === null || !legalEntity.isActive) {
        return err({ kind: 'LegalEntityNotFound', legalEntityId: input.legalEntityId });
      }

      const baseMetadata = input.metadata ?? {};
      const createEntry: PeriodStatusHistoryEntry = {
        event: 'create',
        from: 'open',
        to: 'open',
        reason: null,
        occurredAt: new Date().toISOString(),
        by: ctx.userId,
      };
      const metadata = buildMetadataWithStatusHistory(baseMetadata, createEntry);

      const period = await insertPeriod(tx, {
        tenantId: ctx.tenantId,
        legalEntityId: input.legalEntityId,
        periodKind: input.periodKind,
        startDate: input.startDate,
        endDate: input.endDate,
        notes: input.notes ?? null,
        metadata,
        createdBy: ctx.userId,
      });

      return ok(period);
    });
  } catch (e: unknown) {
    if (isPeriodOverlapViolation(e)) {
      return err({
        kind: 'PeriodOverlap',
        legalEntityId: input.legalEntityId,
        periodKind: input.periodKind,
        startDate: input.startDate,
        endDate: input.endDate,
      });
    }
    throw e;
  }
}
