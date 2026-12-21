import type { BusinessUnitId, HandoverNoteId } from '@bi/core';
import { type Department, isDepartment } from '@bi/org-api';
import type { handoverNotes } from '../infrastructure/db/tables/handover-notes.js';

/**
 * Longest name of a shift on a note. Paired with the DB CHECK
 * `handover_notes_shift_check` in migration 0002.
 */
export const HANDOVER_SHIFT_MAX_LENGTH = 40;

/**
 * Longest text of a note: the frontend's bound. Paired with the DB
 * CHECK `handover_notes_body_check` in migration 0002.
 */
export const HANDOVER_TEXT_MAX_LENGTH = 800;

/**
 * Domain shape of a HandoverNote row: what a department's shift that
 * is ending tells the one that takes over (docs/modules/tasks.md,
 * "HandoverNote").
 *
 * `writtenBy` and `acknowledgedBy` are signed-in users' ids. **`text`
 * is free text and personal data when it names someone: never log it.**
 */
export type HandoverNote = {
  readonly id: HandoverNoteId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  /** Whose handover it is, which decides who reads it. */
  readonly department: Department;
  /** The shift that is ending, as the screen names it. */
  readonly shift: string;
  readonly text: string;
  readonly writtenAt: Date;
  readonly writtenBy: string;
  /** When it was marked as read, and by whom: both or neither. */
  readonly acknowledgedAt: Date | null;
  readonly acknowledgedBy: string | null;
  readonly clientRequestId: string;
  readonly createdAt: Date;
};

/**
 * How far a reader's handover notes go: every department of the venue,
 * or the departments named. The caller says it; this module knows
 * neither users nor roles.
 */
export type HandoverReach = 'all' | readonly Department[];

/** Does this reach take in a department's notes? Pure. */
export const reachCovers = (reach: HandoverReach, department: Department): boolean =>
  reach === 'all' || reach.includes(department);

export const isAcknowledged = (note: Pick<HandoverNote, 'acknowledgedAt'>): boolean =>
  note.acknowledgedAt !== null;

export function rowToHandoverNote(row: typeof handoverNotes.$inferSelect): HandoverNote {
  if (!isDepartment(row.department)) {
    // The table's CHECK says otherwise.
    throw new Error(
      `handover note ${row.id}: the department is a value its CHECK should have refused`,
    );
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    department: row.department,
    shift: row.shift,
    text: row.body,
    writtenAt: row.writtenAt,
    writtenBy: row.writtenBy,
    acknowledgedAt: row.acknowledgedAt,
    acknowledgedBy: row.acknowledgedBy,
    clientRequestId: row.clientRequestId,
    createdAt: row.createdAt,
  };
}
