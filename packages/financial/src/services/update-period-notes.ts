import { type PeriodId, type Result, err, ok } from '@bi/core';
import type { Period } from '../domain/period.js';
import type { Database } from '../infrastructure/db/client.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  findPeriodById,
  updatePeriodNotesField,
} from '../infrastructure/repositories/period-repository.js';

export type UpdatePeriodNotesError = { kind: 'PeriodNotFound'; id: PeriodId };

/**
 * Update the `notes` field on a Period.
 *
 * No status restriction: notes are operator annotations, not ledger
 * data. Even locked periods accept notes edits (locking the ledger is
 * a different concern from locking annotations).
 *
 * Empty string vs null are treated as DISTINCT values, not normalized:
 *   - `notes: ''`  — operator explicitly cleared the note (deliberate
 *                    erasure that the audit trail records).
 *   - `notes: null`— "no note set" / never had a note.
 * Callers that want to map "empty input" to null at the HTTP boundary
 * should do that explicitly; this service preserves the caller's
 * intent.
 *
 * Idempotency: if the new value strictly equals the current value, no
 * UPDATE is issued and `updated_at` is preserved. Mirrors the empty-
 * patch handling in `updateAccountFields`.
 */
export async function updatePeriodNotes(
  db: Database,
  id: PeriodId,
  notes: string | null,
): Promise<Result<Period, UpdatePeriodNotesError>> {
  type Outcome = Result<Period, UpdatePeriodNotesError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const period = await findPeriodById(tx, id);
    if (period === null) {
      return err({ kind: 'PeriodNotFound', id });
    }
    if (period.notes === notes) {
      return ok(period);
    }
    await updatePeriodNotesField(tx, id, notes);
    const refreshed = await findPeriodById(tx, id);
    if (refreshed === null) {
      throw new Error(`updatePeriodNotes: period ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
