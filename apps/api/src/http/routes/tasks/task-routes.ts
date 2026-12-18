import { isOk, parseTaskId } from '@bi/core';
import type { Result } from '@bi/core';
import { withTenantTx } from '@bi/db';
import type { Database } from '@bi/db';
import {
  type TaskStepError,
  type TaskStepInput,
  type TaskWithDetails,
  type TasksDeps,
  assignTask,
  cancelTask,
  completeTask,
  createTask,
  findTaskDetails,
  listTaskTemplates,
  listTasks,
  reopenTask,
  startTask,
} from '@bi/tasks';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { callerAccess } from '../../lib/access-guard.js';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { linksShownTo, resolveAbout, subjectToListBy } from '../../lib/task-subjects.js';
import {
  parseAssignTaskBody,
  parseCancelTaskBody,
  parseCreateTaskBody,
  parseIdParam,
  parseListTasksQuery,
} from '../../validation/tasks/tasks.js';
import {
  TASKS_BASE_PATH,
  type TasksRouteContext,
  replyWithBadId,
  replyWithTaskError,
} from './context.js';
import { serializeTask, serializeTaskTemplate } from './serialize.js';

/**
 * A venue's tasks, for those who hand work out (docs/modules/tasks.md;
 * ADR 0028):
 *
 *   GET  .../tasks/templates
 *   GET  .../tasks/tasks                      ?aboutKind=&aboutId=&source=
 *   POST .../tasks/tasks
 *   GET  .../tasks/tasks/:id
 *   POST .../tasks/tasks/:id/assign           { staffMemberId | null }
 *   POST .../tasks/tasks/:id/start
 *   POST .../tasks/tasks/:id/complete
 *   POST .../tasks/tasks/:id/reopen
 *   POST .../tasks/tasks/:id/cancel           { reason }
 *
 * `POST tasks` takes `clientRequestId`, then either `templateId` or all
 * of `title`, `department`, `priority` and `dueInMinutes`; optionally
 * `detail`, `assigneeStaffMemberId` and `about`, a list of
 * `{ kind, id }` saying what the task is about (`room`,
 * `reservation`). What it is about is checked and labelled here, at
 * the composition root, before the module is asked to write anything
 * (`http/lib/task-subjects.ts`); a task about a reservation is a
 * guest's request. 201 for a new task, 200 for a repeat of a
 * `clientRequestId` the venue has seen.
 *
 * The list without `about` is every task still to do and those
 * finished or cancelled in the last seven days; with it, every task
 * about that one thing. `source` narrows either: `maintenance` is the
 * venue's faults. Neither is paged.
 *
 * Every step answers with the task, and a step asked twice changes
 * nothing. A task's links are the ones the caller may see: a stay only
 * for someone who may read reservations.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body, query or id
 *   403 - `not_permitted`: a stay named by someone who may not read
 *         reservations; `module_not_enabled`: the module that owns the
 *         thing is off for the venue
 *   404 - no such task, template or thing in this unit
 *   409 - a step that cannot be taken from the task's status; an
 *         assignee who does not work here; a template no longer
 *         offered; a stay that is over, or that holds another room
 */
const TEMPLATES = `${TASKS_BASE_PATH}/templates`;
const TASKS = `${TASKS_BASE_PATH}/tasks`;
const TASK = `${TASKS}/:id`;

export function registerTaskRoutes(app: FastifyInstance, ctx: TasksRouteContext): void {
  const preHandler = ctx.guard;
  const { userDb: db, deps, modules } = ctx;

  /** The task as this caller may see it. */
  const forCaller = (request: FastifyRequest, entry: TaskWithDetails) =>
    serializeTask(
      entry,
      linksShownTo(
        { unit: guardedBusinessUnit(request), access: callerAccess(request) },
        entry.links,
      ),
    );

  app.get(TEMPLATES, { preHandler }, async (request, reply) => {
    const unit = guardedBusinessUnit(request);
    const templates = await withTenantTx(db, (tx) => listTaskTemplates(tx, unit.id));
    return reply.code(200).send({ templates: templates.map(serializeTaskTemplate) });
  });

  app.get(TASKS, { preHandler }, async (request, reply) => {
    const query = parseListTasksQuery(request.query);
    if (!isOk(query)) {
      return reply.code(400).send({ error: 'invalid_query', issues: query.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const access = callerAccess(request);
    let options: Parameters<typeof listTasks>[3] =
      query.value.source === undefined ? {} : { source: query.value.source };
    if (query.value.about !== undefined) {
      const subject = subjectToListBy({ unit, access }, query.value.about);
      if (!isOk(subject)) return replyWithTaskError(reply, subject.error);
      options = { ...options, about: subject.value };
    }
    const tasks = await withTenantTx(db, (tx) => listTasks(tx, deps, unit.id, options));
    return reply.code(200).send({ tasks: tasks.map((entry) => forCaller(request, entry)) });
  });

  app.post(TASKS, { preHandler }, async (request, reply) => {
    const body = parseCreateTaskBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      switch (e.kind) {
        case 'InvalidBody':
          return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
        case 'InvalidClientRequestId':
          return reply.code(400).send({ error: 'invalid_client_request_id' });
        case 'InvalidTaskContent':
          return reply.code(400).send({ error: 'invalid_task_content' });
        case 'InvalidTemplateId':
          return reply.code(400).send({ error: 'invalid_task_template_id', details: e.details });
        case 'InvalidStaffMemberId':
          return reply.code(400).send({ error: 'invalid_staff_member_id', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);
    const { about, ...content } = body.value;
    // What the task is about is checked first: nothing is written for a
    // room that is not there or a stay the caller may not name.
    const resolved = await withTenantTx(db, (tx) =>
      resolveAbout(tx, { modules, unit, access: callerAccess(request) }, about),
    );
    if (!isOk(resolved)) return replyWithTaskError(reply, resolved.error);

    const result = await createTask(db, deps, {
      ...content,
      businessUnitId: unit.id,
      source: resolved.value.forGuest ? 'guest-request' : 'manual',
      links: resolved.value.links,
    });
    if (!isOk(result)) return replyWithTaskError(reply, result.error);
    return reply.code(result.value.repeated ? 200 : 201).send(forCaller(request, result.value));
  });

  app.get(TASK, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseTaskId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'task', path);
    const unit = guardedBusinessUnit(request);
    const found = await withTenantTx(db, (tx) => findTaskDetails(tx, deps, unit.id, path.id));
    if (found === null) return reply.code(404).send({ error: 'task_not_found', id: path.id });
    return reply.code(200).send(forCaller(request, found));
  });

  app.post(`${TASK}/assign`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseTaskId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'task', path);
    const body = parseAssignTaskBody(request.body);
    if (!isOk(body)) {
      const e = body.error;
      return e.kind === 'InvalidBody'
        ? reply.code(400).send({ error: 'invalid_body', issues: e.issues })
        : reply.code(400).send({ error: 'invalid_staff_member_id', details: e.details });
    }
    const result = await assignTask(db, deps, {
      businessUnitId: guardedBusinessUnit(request).id,
      taskId: path.id,
      staffMemberId: body.value.staffMemberId,
    });
    if (!isOk(result)) return replyWithTaskError(reply, result.error);
    return reply.code(200).send(forCaller(request, result.value));
  });

  // Three steps that take nothing but the task.
  const steps: Record<
    'start' | 'complete' | 'reopen',
    (
      db: Database,
      deps: TasksDeps,
      input: TaskStepInput,
    ) => Promise<Result<TaskWithDetails, TaskStepError>>
  > = { start: startTask, complete: completeTask, reopen: reopenTask };
  for (const [name, step] of Object.entries(steps)) {
    app.post(`${TASK}/${name}`, { preHandler }, async (request, reply) => {
      const path = parseIdParam(request.params, parseTaskId);
      if (path.kind !== 'ok') return replyWithBadId(reply, 'task', path);
      const result = await step(db, deps, {
        businessUnitId: guardedBusinessUnit(request).id,
        taskId: path.id,
      });
      if (!isOk(result)) return replyWithTaskError(reply, result.error);
      return reply.code(200).send(forCaller(request, result.value));
    });
  }

  app.post(`${TASK}/cancel`, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseTaskId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'task', path);
    const body = parseCancelTaskBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const result = await cancelTask(db, deps, {
      businessUnitId: guardedBusinessUnit(request).id,
      taskId: path.id,
      reason: body.value.reason,
    });
    if (!isOk(result)) return replyWithTaskError(reply, result.error);
    return reply.code(200).send(forCaller(request, result.value));
  });
}
