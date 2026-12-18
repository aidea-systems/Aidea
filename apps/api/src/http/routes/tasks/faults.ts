import { isOk } from '@bi/core';
import { withTenantTx } from '@bi/db';
import { reportFault } from '@bi/tasks';
import type { FastifyInstance } from 'fastify';
import { callerAccess } from '../../lib/access-guard.js';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { linksShownToWorker, resolveAbout } from '../../lib/task-subjects.js';
import { parseReportFaultBody } from '../../validation/tasks/tasks.js';
import { TASKS_BASE_PATH, type TasksRouteContext, replyWithTaskError } from './context.js';
import { serializeTask } from './serialize.js';

/**
 * Reporting a fault (docs/modules/tasks.md, "A fault"; ADR 0028,
 * "Faults"):
 *
 *   POST .../tasks/faults   { clientRequestId, title, priority, detail?, about? }
 *
 * Something is broken. A fault is a task for the maintenance
 * department, due by its priority, offered to that department and
 * taken by whoever starts it. `about` may name one room, checked like
 * every task's (`http/lib/task-subjects.ts`).
 *
 * It asks `faults.report` and not `tasks.write`: a housekeeper who
 * finds a broken lamp says so here, and can add or cancel no task. 201
 * for a new fault, 200 for a repeat of a `clientRequestId` the venue
 * has seen. The answer is the task as a person doing the work sees it,
 * with its room.
 *
 * Reading a venue's faults is `GET .../tasks/tasks?source=maintenance`,
 * for whoever reads its tasks; a technician finds them on `mine`.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body
 *   403 - `module_not_enabled`: the module that owns the room is off
 *   404 - no such room in this unit
 */
export function registerFaultRoutes(app: FastifyInstance, ctx: TasksRouteContext): void {
  const { userDb: db, deps, modules } = ctx;

  app.post(`${TASKS_BASE_PATH}/faults`, { preHandler: ctx.guard }, async (request, reply) => {
    const body = parseReportFaultBody(request.body);
    if (!isOk(body)) {
      return body.error.kind === 'InvalidBody'
        ? reply.code(400).send({ error: 'invalid_body', issues: body.error.issues })
        : reply.code(400).send({ error: 'invalid_client_request_id' });
    }
    const unit = guardedBusinessUnit(request);
    const { about, ...fault } = body.value;
    const resolved = await withTenantTx(db, (tx) =>
      resolveAbout(tx, { modules, unit, access: callerAccess(request) }, about),
    );
    if (!isOk(resolved)) return replyWithTaskError(reply, resolved.error);

    const result = await reportFault(db, deps, {
      ...fault,
      businessUnitId: unit.id,
      links: resolved.value.links,
    });
    if (!isOk(result)) return replyWithTaskError(reply, result.error);
    return reply
      .code(result.value.repeated ? 200 : 201)
      .send(serializeTask(result.value, linksShownToWorker(result.value.links)));
  });
}
