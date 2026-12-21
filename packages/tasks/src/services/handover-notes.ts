import {
  type BusinessUnitId,
  type HandoverNoteId,
  type Result,
  err,
  getCurrentTenantContext,
  isOk,
  isValidUuid,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import type { Department } from '@bi/org-api';
import {
  HANDOVER_SHIFT_MAX_LENGTH,
  HANDOVER_TEXT_MAX_LENGTH,
  type HandoverNote,
  type HandoverReach,
  isAcknowledged,
  reachCovers,
} from '../domain/handover-note.js';
import { isTextWithin } from '../domain/task.js';
import {
  findHandoverNoteByClientRequestId,
  insertHandoverNote,
  isHandoverNoteClientRequestUniqueViolation,
  listCurrentHandoverNotes,
  lockHandoverNoteById,
  writeHandoverAcknowledgement,
} from '../infrastructure/repositories/handover-note-repository.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TasksDeps } from './tasks-deps.js';

/** How far back a note that was read is still on a venue's list. */
const LIST_REACH_MS = 7 * 24 * 60 * 60 * 1000;

export type WriteHandoverNoteInput = {
  businessUnitId: BusinessUnitId;
  /** A UUID the client makes once per form. A second request with it makes no second note. */
  clientRequestId: string;
  /**
   * Whose handover it is. **The caller has checked that the writer may
   * write for this department** (docs/modules/tasks.md, "HandoverNote",
   * "Who reads what"): this module knows neither users nor roles.
   */
  department: Department;
  /** The shift that is ending, as the screen names it; already trimmed. */
  shift: string;
  /** What the next shift needs to know; already trimmed. */
  text: string;
};

export type WriteHandoverNoteError =
  | BusinessUnitGateError
  | { kind: 'InvalidClientRequestId' }
  | { kind: 'InvalidHandoverShift' }
  | { kind: 'InvalidHandoverText' };

/** The note, and whether this request made it or an earlier one with the same id did. */
export type WrittenHandoverNote = { readonly note: HandoverNote; readonly repeated: boolean };

/**
 * Write a handover note (docs/modules/tasks.md, "HandoverNote"): by the
 * signed-in user, at the server's time, for one department's next
 * shift. A note is never changed afterwards.
 *
 * Safe to repeat: a `clientRequestId` this business unit has seen
 * returns the note it made, with `repeated: true`, and does nothing
 * else; the request is not compared with the original. Two copies that
 * race make one note.
 *
 * An error never repeats the text: it can name a guest.
 *
 * Tenant context required. `err` means nothing was written.
 */
export async function writeHandoverNote(
  db: Database,
  deps: Pick<TasksDeps, 'clock' | 'businessUnits'>,
  input: WriteHandoverNoteInput,
): Promise<Result<WrittenHandoverNote, WriteHandoverNoteError>> {
  const { businessUnitId, clientRequestId, department, shift, text } = input;
  if (!isValidUuid(clientRequestId)) return err({ kind: 'InvalidClientRequestId' });
  if (!isTextWithin(shift, HANDOVER_SHIFT_MAX_LENGTH)) return err({ kind: 'InvalidHandoverShift' });
  if (!isTextWithin(text, HANDOVER_TEXT_MAX_LENGTH)) return err({ kind: 'InvalidHandoverText' });
  const { tenantId, userId } = getCurrentTenantContext();

  type Outcome = Result<WrittenHandoverNote, WriteHandoverNoteError>;
  const attempt = () =>
    withTenantTx(db, async (tx): Promise<Outcome> => {
      const earlier = await findHandoverNoteByClientRequestId(tx, businessUnitId, clientRequestId);
      if (earlier !== null) return ok({ note: earlier, repeated: true });

      const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
      if (!isOk(gate)) return err(gate.error);

      const note = await insertHandoverNote(tx, {
        tenantId,
        businessUnitId,
        department,
        shift,
        text,
        writtenAt: deps.clock(),
        writtenBy: userId,
        clientRequestId,
      });
      return ok({ note, repeated: false });
    });
  try {
    return await attempt();
  } catch (e) {
    // A copy of this request got in between the look and the insert.
    // Its note is there now: the second look finds it.
    if (isHandoverNoteClientRequestUniqueViolation(e)) return attempt();
    throw e;
  }
}

export type AcknowledgeHandoverNoteInput = {
  businessUnitId: BusinessUnitId;
  noteId: HandoverNoteId;
  /** How far the reader's notes go. A note outside it is not found to them. */
  reach: HandoverReach;
};

export type AcknowledgeHandoverNoteError =
  | BusinessUnitGateError
  | { kind: 'HandoverNoteNotFound'; id: HandoverNoteId };

/**
 * Mark a handover note as read, by the signed-in user. **Once, by one
 * person**: a note that was read already is answered as it is, with the
 * reader it has, so two people who press at once get one reader. The
 * note's row is locked for that.
 *
 * Anyone the note is within reach of may mark it, the person who wrote
 * it included (the frontend's rule).
 *
 * Tenant context required. `err` means nothing was written.
 */
export async function acknowledgeHandoverNote(
  db: Database,
  deps: Pick<TasksDeps, 'clock' | 'businessUnits'>,
  input: AcknowledgeHandoverNoteInput,
): Promise<Result<HandoverNote, AcknowledgeHandoverNoteError>> {
  const { businessUnitId, noteId, reach } = input;
  const { userId } = getCurrentTenantContext();
  return withTenantTx(db, async (tx) => {
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);

    const note = await lockHandoverNoteById(tx, businessUnitId, noteId);
    if (note === null || !reachCovers(reach, note.department)) {
      return err({ kind: 'HandoverNoteNotFound', id: noteId });
    }
    if (isAcknowledged(note)) return ok(note);

    // Never before the note was written: two servers' clocks need not agree.
    const now = deps.clock();
    const at = now.getTime() < note.writtenAt.getTime() ? note.writtenAt : now;
    return ok(
      await writeHandoverAcknowledgement(tx, noteId, {
        acknowledgedAt: at,
        acknowledgedBy: userId,
      }),
    );
  });
}

/**
 * A venue's handover notes within a reader's reach: every note nobody
 * has read yet, whatever its age, and those written in the last seven
 * days. The newest first. Not paged: a venue writes a few a day.
 */
export async function listHandoverNotes(
  tx: TenantTx,
  deps: Pick<TasksDeps, 'clock'>,
  businessUnitId: BusinessUnitId,
  options: { reach: HandoverReach },
): Promise<HandoverNote[]> {
  const since = new Date(deps.clock().getTime() - LIST_REACH_MS);
  return listCurrentHandoverNotes(
    tx,
    businessUnitId,
    since,
    options.reach === 'all' ? undefined : options.reach,
  );
}
