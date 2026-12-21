import { isOk, parseHandoverNoteId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { type Department, listUserNames } from '@bi/org';
import {
  type HandoverNote,
  type HandoverReach,
  acknowledgeHandoverNote,
  listHandoverNotes,
  reachCovers,
  writeHandoverNote,
} from '@bi/tasks';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { handoverReach } from '../../../access.js';
import { callerAccess } from '../../lib/access-guard.js';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { parseIdParam, parseWriteHandoverBody } from '../../validation/tasks/tasks.js';
import {
  TASKS_BASE_PATH,
  type TasksRouteContext,
  replyWithBadId,
  replyWithTaskError,
} from './context.js';
import { serializeHandoverNote } from './serialize.js';

/**
 * Handover notes (docs/modules/tasks.md, "HandoverNote"; ADR 0028,
 * "Handover notes"):
 *
 *   GET  .../tasks/handover
 *   POST .../tasks/handover                   { clientRequestId, shift, text, department? }
 *   POST .../tasks/handover/:id/acknowledge
 *
 * What a department's shift that is ending tells the next one. **A note
 * belongs to a department, and a caller reads, writes and marks only
 * within their reach**: every department for someone who holds
 * `handover.all` at the venue, otherwise the departments of the roles
 * they hold there (`handoverReach`). The reception's notes name guests,
 * and housekeeping must not read them.
 *
 * The module knows neither users nor roles; the reach is worked out
 * here. So are the names of who wrote a note and who read it, from
 * `org`'s user profiles: a colleague's name on a note of one's own
 * department.
 *
 * `GET` answers `{ departments, notes }`, `departments` being what the
 * caller may write for: `"all"` or a list. `POST` may leave
 * `department` out when the caller works in exactly one. 201 for a new
 * note, 200 for a repeat of a `clientRequestId` the venue has seen.
 * `acknowledge` answers the note, 200 whether this call marked it or it
 * was read already.
 *
 * **The text of a note is never logged and never repeated in a
 * refusal.**
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body or id; `department_required` when the caller
 *         works in several departments, or reads every one, and named
 *         none
 *   403 - `not_permitted`, naming `handover.all`: a note for a
 *         department that is not the caller's
 *   404 - `handover_note_not_found`: no such note in this unit within
 *         the caller's reach
 *   409 - the venue is closed; `no_department` for a caller who works
 *         in none and so has nowhere to write
 */

const HANDOVER = `${TASKS_BASE_PATH}/handover`;

/** Each user's name by id, for the notes about to be sent. */
async function namesOfUsers(db: Database): Promise<(userId: string) => string | null> {
  const names = await withTenantTx(db, (tx) => listUserNames(tx));
  const byId = new Map(names.map((entry) => [entry.userId, entry.name]));
  return (userId) => byId.get(userId) ?? null;
}

export function registerHandoverRoutes(app: FastifyInstance, ctx: TasksRouteContext): void {
  const preHandler = ctx.guard;
  const { userDb: db, deps } = ctx;
  const reachOf = (request: FastifyRequest): HandoverReach =>
    handoverReach(callerAccess(request), guardedBusinessUnit(request));

  app.get(HANDOVER, { preHandler }, async (request, reply) => {
    const unit = guardedBusinessUnit(request);
    const reach = reachOf(request);
    const notes = await withTenantTx(db, (tx) => listHandoverNotes(tx, deps, unit.id, { reach }));
    const nameOf = await namesOfUsers(db);
    return reply.code(200).send({
      departments: reach,
      notes: notes.map((note) => serializeHandoverNote(note, nameOf)),
    });
  });

  app.post(HANDOVER, { preHandler }, async (request, reply) => {
    const body = parseWriteHandoverBody(request.body);
    if (!isOk(body)) {
      return body.error.kind === 'InvalidBody'
        ? reply.code(400).send({ error: 'invalid_body', issues: body.error.issues })
        : reply.code(400).send({ error: 'invalid_client_request_id' });
    }
    const reach = reachOf(request);
    let department: Department;
    if (body.value.department !== undefined) {
      if (!reachCovers(reach, body.value.department)) {
        // The shape the access check answers with: this is its question, asked one step later.
        return reply.code(403).send({ error: 'not_permitted', permission: 'handover.all' });
      }
      department = body.value.department;
    } else {
      if (reach !== 'all' && reach.length === 0) {
        return reply.code(409).send({ error: 'no_department' });
      }
      const [only, ...others] = reach === 'all' ? [] : reach;
      if (only === undefined || others.length > 0) {
        return reply.code(400).send({ error: 'department_required' });
      }
      department = only;
    }

    const result = await writeHandoverNote(db, deps, {
      businessUnitId: guardedBusinessUnit(request).id,
      clientRequestId: body.value.clientRequestId,
      department,
      shift: body.value.shift,
      text: body.value.text,
    });
    if (!isOk(result)) return replyWithTaskError(reply, result.error);
    return reply
      .code(result.value.repeated ? 200 : 201)
      .send(serializeHandoverNote(result.value.note, await namesOfUsers(db)));
  });

  app.post(`${HANDOVER}/:id/acknowledge`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseHandoverNoteId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'handover_note', path);
    const result = await acknowledgeHandoverNote(db, deps, {
      businessUnitId: guardedBusinessUnit(request).id,
      noteId: path.id,
      reach: reachOf(request),
    });
    if (!isOk(result)) return replyWithTaskError(reply, result.error);
    const note: HandoverNote = result.value;
    return reply.code(200).send(serializeHandoverNote(note, await namesOfUsers(db)));
  });
}
