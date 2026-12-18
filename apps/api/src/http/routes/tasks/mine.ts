import { type StaffMemberId, getCurrentTenantContext, isOk, parseTaskId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { findUserWithStaffMember } from '@bi/org';
import { type TaskWorker, completeTask, readMyTasks, startTask } from '@bi/tasks';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { departmentsAtUnit } from '../../../access.js';
import { callerAccess } from '../../lib/access-guard.js';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { linksShownToWorker } from '../../lib/task-subjects.js';
import { parseIdParam } from '../../validation/tasks/tasks.js';
import {
  TASKS_BASE_PATH,
  type TasksRouteContext,
  replyWithBadId,
  replyWithTaskError,
} from './context.js';
import { serializeMyTasks, serializeTask } from './serialize.js';

/**
 * A person's own tasks, for those who do the work (docs/modules/
 * tasks.md, "A person's own tasks"; ADR 0028, decisions 4 to 6):
 *
 *   GET  .../tasks/mine
 *   POST .../tasks/mine/:id/start
 *   POST .../tasks/mine/:id/complete
 *
 * The tasks given to the staff member the signed-in user is linked to,
 * and the tasks of their departments that nobody has. Starting or
 * completing one of the latter makes it theirs.
 *
 * The module knows neither users nor roles. Who the caller is, is read
 * here: the staff member from `org`'s link, the departments from the
 * roles the caller holds at this venue (`departmentsAtUnit`).
 *
 * A user who is not linked reads an empty list with `staffMember:
 * null`, and is answered 409 `not_linked_to_staff` for a step. A task
 * that is someone else's, or of another department, is 404, as if it
 * were not there: so is one that a colleague took a moment earlier.
 *
 * **A task here is shown with its room and without its stay.**
 */
const MINE = `${TASKS_BASE_PATH}/mine`;

/** The staff member the signed-in user is linked to, or `null`. */
async function myStaffMember(db: Database): Promise<StaffMemberId | null> {
  const { userId } = getCurrentTenantContext();
  const found = await withTenantTx(db, (tx) => findUserWithStaffMember(tx, userId));
  return found?.staffMember?.id ?? null;
}

export function registerMyTaskRoutes(app: FastifyInstance, ctx: TasksRouteContext): void {
  const preHandler = ctx.guard;
  const { userDb: db, deps } = ctx;

  const departmentsOf = (request: FastifyRequest) =>
    departmentsAtUnit(callerAccess(request), guardedBusinessUnit(request));

  app.get(MINE, { preHandler }, async (request, reply) => {
    const unit = guardedBusinessUnit(request);
    const departments = departmentsOf(request);
    const staffMemberId = await myStaffMember(db);
    if (staffMemberId === null) {
      return reply.code(200).send({ staffMember: null, departments, tasks: [] });
    }
    const mine = await withTenantTx(db, (tx) =>
      readMyTasks(tx, deps, unit.id, { staffMemberId, departments }),
    );
    // The guard has just read the unit; `null` means it vanished in between.
    if (mine === null) return reply.code(404).send({ error: 'business_unit_not_found' });
    return reply.code(200).send(serializeMyTasks(mine, departments, linksShownToWorker));
  });

  for (const [name, step] of Object.entries({ start: startTask, complete: completeTask })) {
    app.post(`${MINE}/:id/${name}`, { preHandler }, async (request, reply) => {
      const path = parseIdParam(request.params, parseTaskId);
      if (path.kind !== 'ok') return replyWithBadId(reply, 'task', path);
      const staffMemberId = await myStaffMember(db);
      if (staffMemberId === null) return reply.code(409).send({ error: 'not_linked_to_staff' });
      const worker: TaskWorker = { staffMemberId, departments: departmentsOf(request) };
      const result = await step(db, deps, {
        businessUnitId: guardedBusinessUnit(request).id,
        taskId: path.id,
        as: worker,
      });
      if (!isOk(result)) return replyWithTaskError(reply, result.error);
      return reply
        .code(200)
        .send(serializeTask(result.value, linksShownToWorker(result.value.links)));
    });
  }
}
