import type { BusinessUnitId, HandoverNoteId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { Department } from '@bi/org-api';
import { and, desc, eq, gte, inArray, isNull, or } from 'drizzle-orm';
import { type HandoverNote, rowToHandoverNote } from '../../domain/handover-note.js';
import { handoverNotes } from '../db/tables/handover-notes.js';

export async function insertHandoverNote(
  tx: TenantTx,
  data: {
    tenantId: string;
    businessUnitId: BusinessUnitId;
    department: Department;
    shift: string;
    text: string;
    writtenAt: Date;
    writtenBy: string;
    clientRequestId: string;
  },
): Promise<HandoverNote> {
  const { text, ...rest } = data;
  const inserted = await tx
    .insert(handoverNotes)
    .values({ ...rest, body: text })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error('insertHandoverNote: returning() yielded no row');
  return rowToHandoverNote(row);
}

/**
 * A note of a business unit by its id, with the row locked until the
 * transaction ends, or `null`: also for a note of another venue. Two
 * people who mark one note as read do so in turn.
 */
export async function lockHandoverNoteById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: HandoverNoteId,
): Promise<HandoverNote | null> {
  const rows = await tx
    .select()
    .from(handoverNotes)
    .where(and(eq(handoverNotes.id, id), eq(handoverNotes.businessUnitId, businessUnitId)))
    .limit(1)
    .for('update');
  const row = rows[0];
  return row ? rowToHandoverNote(row) : null;
}

/** The note a client request made in this business unit, or `null`. */
export async function findHandoverNoteByClientRequestId(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  clientRequestId: string,
): Promise<HandoverNote | null> {
  const rows = await tx
    .select()
    .from(handoverNotes)
    .where(
      and(
        eq(handoverNotes.businessUnitId, businessUnitId),
        eq(handoverNotes.clientRequestId, clientRequestId),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? rowToHandoverNote(row) : null;
}

export function isHandoverNoteClientRequestUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'handover_notes_client_request_unique';
}

/**
 * Say that a note was read. **The caller holds the note's row and has
 * seen that nobody read it yet**: the database refuses a second reader.
 */
export async function writeHandoverAcknowledgement(
  tx: TenantTx,
  id: HandoverNoteId,
  acknowledgement: { acknowledgedAt: Date; acknowledgedBy: string },
): Promise<HandoverNote> {
  const updated = await tx
    .update(handoverNotes)
    .set(acknowledgement)
    .where(eq(handoverNotes.id, id))
    .returning();
  const row = updated[0];
  if (!row) throw new Error(`writeHandoverAcknowledgement: note ${id} is not there`);
  return rowToHandoverNote(row);
}

/**
 * A venue's notes that nobody has read yet, whatever their age, and
 * those written since `since`; of the departments named, or of every
 * department when none is. The newest first.
 */
export async function listCurrentHandoverNotes(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  since: Date,
  departments?: readonly Department[],
): Promise<HandoverNote[]> {
  if (departments !== undefined && departments.length === 0) return [];
  const rows = await tx
    .select()
    .from(handoverNotes)
    .where(
      and(
        eq(handoverNotes.businessUnitId, businessUnitId),
        departments === undefined ? undefined : inArray(handoverNotes.department, [...departments]),
        or(isNull(handoverNotes.acknowledgedAt), gte(handoverNotes.writtenAt, since)),
      ),
    )
    .orderBy(desc(handoverNotes.writtenAt), handoverNotes.id);
  return rows.map(rowToHandoverNote);
}
