import { type Result, type SourceRecordId, err, ok } from '@bi/core';
import type { SourceRecord } from '../domain/source-record.js';
import type { Database } from '../infrastructure/db/client.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  findSourceRecordById,
  updateSourceRecordNotesField,
} from '../infrastructure/repositories/source-record-repository.js';

export type UpdateSourceRecordNotesError = {
  kind: 'SourceRecordNotFound';
  id: SourceRecordId;
};

/**
 * Update the `notes` field on a SourceRecord.
 *
 * Notes are editable indefinitely; they are operator annotations, not
 * external data, and editing them does not violate ADR 0008's
 * preservation rule. SourceRecord has no status (it's append-only
 * entirely), so this is the only mutable field exposed by the
 * service layer.
 *
 * Empty string and null are stored DISTINCTLY, not normalized:
 *   - `notes: ''`   — operator explicitly cleared the note (a
 *                     deliberate erasure that the audit trail records).
 *   - `notes: null` — "no note set" / never had a note.
 * Callers that want to map "empty input" to null at the HTTP boundary
 * should do that explicitly; this service preserves the caller's
 * intent.
 *
 * Idempotency: if the new value strictly equals the current value,
 * no UPDATE is issued and `updated_at` is preserved. Mirrors the
 * empty-patch handling in `updatePeriodNotes`.
 */
export async function updateSourceRecordNotes(
  db: Database,
  id: SourceRecordId,
  notes: string | null,
): Promise<Result<SourceRecord, UpdateSourceRecordNotesError>> {
  type Outcome = Result<SourceRecord, UpdateSourceRecordNotesError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const record = await findSourceRecordById(tx, id);
    if (record === null) {
      return err({ kind: 'SourceRecordNotFound', id });
    }
    if (record.notes === notes) {
      return ok(record);
    }
    await updateSourceRecordNotesField(tx, id, notes);
    const refreshed = await findSourceRecordById(tx, id);
    if (refreshed === null) {
      throw new Error(`updateSourceRecordNotes: record ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
