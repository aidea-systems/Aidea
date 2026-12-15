import {
  assignHousekeepingTask,
  completeHousekeepingTask,
  inspectHousekeepingTask,
  readHousekeepingBoard,
  readMyHousekeepingTasks,
  startHousekeepingTask,
} from '@bi/accommodation';
import {
  type StaffMemberId,
  getCurrentTenantContext,
  isOk,
  localCalendarDateOf,
  parseHousekeepingTaskId,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { findUserWithStaffMember } from '@bi/org';
import type { FastifyInstance } from 'fastify';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import {
  parseAssignTaskBody,
  parseCompleteTaskBody,
} from '../../validation/accommodation/housekeeping.js';
import { parseIdParam } from '../../validation/accommodation/lists.js';
import {
  ACCOMMODATION_BASE_PATH,
  type AccommodationRouteContext,
  replyWithAccommodationError,
  replyWithBadId,
} from './context.js';
import {
  serializeHousekeepingBoard,
  serializeHousekeepingTask,
  serializeMyHousekeepingTasks,
} from './serialize.js';

/**
 * Housekeeping: the cleans of a venue's rooms (docs/modules/
 * accommodation.md, "HousekeepingTask"; ADR 0024, "Housekeeping:
 * cleaning tasks"):
 *
 *   GET  .../accommodation/housekeeping
 *   POST .../accommodation/housekeeping/tasks/:id/assign     { staffMemberId | null }
 *   POST .../accommodation/housekeeping/tasks/:id/start
 *   POST .../accommodation/housekeeping/tasks/:id/complete   { issue? }
 *   POST .../accommodation/housekeeping/tasks/:id/inspect
 *
 *   GET  .../accommodation/housekeeping/mine
 *   POST .../accommodation/housekeeping/mine/:id/start
 *   POST .../accommodation/housekeeping/mine/:id/complete    { issue? }
 *
 * The board and the `tasks` routes are a supervisor's; `mine` is a room
 * attendant's (ADR 0026, decision 17): the tasks given to the staff
 * member the signed-in user is linked to. Whose they are is read here,
 * from `org`, and handed to accommodation as a staff member. A user
 * who is not linked reads an empty list with `staffMember: null`, and
 * is answered 409 `not_linked_to_staff` for a step; a task that is not
 * theirs is 404, as if it were not there.
 *
 * A task is written by the server when a room becomes dirty (a guest
 * leaves it, it comes back into service, someone says so); there is no
 * route that makes one. A room is dirty exactly when it has a task that
 * is still to do.
 *
 * The board is what housekeeping looks at for the venue's own date: the
 * tasks still to do, those finished or inspected today, and those that
 * still wait for an inspection, each with its room and whether a guest
 * is due into it; and the venue's staff with their rooms. **No guest's
 * name is in it.**
 *
 * `complete` makes the room `clean`, so a guest can be checked in to
 * it; `inspect` makes it `inspected`, if nothing has dirtied it since.
 * `start`, `complete` and `inspect` asked a second time change nothing
 * and answer with the task as it is. Every step answers with the task.
 * Who took a step is the signed-in user; the assignee is a staff member
 * and a name on the board.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body or id
 *   404 - no such task in this unit
 *   409 - the task is finished (assign, start); the task is not
 *         finished yet (inspect); the person does not work at this
 *         venue
 */
const BOARD = `${ACCOMMODATION_BASE_PATH}/housekeeping`;
const TASK = `${BOARD}/tasks/:id`;
const MINE = `${BOARD}/mine`;

/** The staff member the signed-in user is linked to, or `null`. */
async function myStaffMember(db: Database): Promise<StaffMemberId | null> {
  const { userId } = getCurrentTenantContext();
  const found = await withTenantTx(db, (tx) => findUserWithStaffMember(tx, userId));
  return found?.staffMember?.id ?? null;
}

export function registerHousekeepingRoutes(
  app: FastifyInstance,
  ctx: AccommodationRouteContext,
): void {
  const preHandler = ctx.guard;
  const { userDb: db, deps } = ctx;

  app.get(BOARD, { preHandler }, async (request, reply) => {
    const unit = guardedBusinessUnit(request);
    const board = await withTenantTx(db, (tx) => readHousekeepingBoard(tx, deps, unit.id));
    // The guard has just read the unit; `null` means it vanished in between.
    if (board === null) return reply.code(404).send({ error: 'business_unit_not_found' });
    return reply.code(200).send(serializeHousekeepingBoard(board));
  });

  app.get(MINE, { preHandler }, async (request, reply) => {
    const unit = guardedBusinessUnit(request);
    const staffMemberId = await myStaffMember(db);
    if (staffMemberId === null) {
      return reply.code(200).send({
        today: localCalendarDateOf(deps.clock(), unit.timeZone).toISOString().slice(0, 10),
        staffMember: null,
        tasks: [],
      });
    }
    const mine = await withTenantTx(db, (tx) =>
      readMyHousekeepingTasks(tx, deps, unit.id, staffMemberId),
    );
    if (mine === null) return reply.code(404).send({ error: 'business_unit_not_found' });
    return reply.code(200).send(serializeMyHousekeepingTasks(mine));
  });

  app.post(`${MINE}/:id/start`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseHousekeepingTaskId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'housekeeping_task', path);
    const staffMemberId = await myStaffMember(db);
    if (staffMemberId === null) return reply.code(409).send({ error: 'not_linked_to_staff' });
    const result = await startHousekeepingTask(db, deps, {
      businessUnitId: guardedBusinessUnit(request).id,
      taskId: path.id,
      assignedTo: staffMemberId,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeHousekeepingTask(result.value));
  });

  app.post(`${MINE}/:id/complete`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseHousekeepingTaskId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'housekeeping_task', path);
    const body = parseCompleteTaskBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const staffMemberId = await myStaffMember(db);
    if (staffMemberId === null) return reply.code(409).send({ error: 'not_linked_to_staff' });
    const result = await completeHousekeepingTask(db, deps, {
      businessUnitId: guardedBusinessUnit(request).id,
      taskId: path.id,
      ...body.value,
      assignedTo: staffMemberId,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeHousekeepingTask(result.value));
  });

  app.post(`${TASK}/assign`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseHousekeepingTaskId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'housekeeping_task', path);
    const body = parseAssignTaskBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      return e.kind === 'InvalidBody'
        ? reply.code(400).send({ error: 'invalid_body', issues: e.issues })
        : reply.code(400).send({ error: 'invalid_staff_member_id', details: e.details });
    }
    const unit = guardedBusinessUnit(request);
    const result = await assignHousekeepingTask(db, deps, {
      businessUnitId: unit.id,
      taskId: path.id,
      staffMemberId: body.value.staffMemberId,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeHousekeepingTask(result.value));
  });

  app.post(`${TASK}/start`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseHousekeepingTaskId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'housekeeping_task', path);
    const unit = guardedBusinessUnit(request);
    const result = await startHousekeepingTask(db, deps, {
      businessUnitId: unit.id,
      taskId: path.id,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeHousekeepingTask(result.value));
  });

  app.post(`${TASK}/complete`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseHousekeepingTaskId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'housekeeping_task', path);
    const body = parseCompleteTaskBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const result = await completeHousekeepingTask(db, deps, {
      businessUnitId: unit.id,
      taskId: path.id,
      ...body.value,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeHousekeepingTask(result.value));
  });

  app.post(`${TASK}/inspect`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseHousekeepingTaskId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'housekeeping_task', path);
    const unit = guardedBusinessUnit(request);
    const result = await inspectHousekeepingTask(db, deps, {
      businessUnitId: unit.id,
      taskId: path.id,
    });
    if (!isOk(result)) return replyWithAccommodationError(reply, result.error);
    return reply.code(200).send(serializeHousekeepingTask(result.value));
  });
}
