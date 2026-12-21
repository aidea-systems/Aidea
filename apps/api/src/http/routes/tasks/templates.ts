import { type Result, isOk, parseTaskTemplateId } from '@bi/core';
import { withTenantTx } from '@bi/db';
import type { Database } from '@bi/db';
import {
  type TaskTemplate,
  type TaskTemplateLifecycleError,
  type TaskTemplateLifecycleInput,
  type TasksDeps,
  createTaskTemplate,
  deactivateTaskTemplate,
  listTaskTemplates,
  reactivateTaskTemplate,
  updateTaskTemplate,
} from '@bi/tasks';
import type { FastifyInstance } from 'fastify';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { parseLifecycleBody } from '../../validation/lifecycle.js';
import {
  parseCreateTemplateBody,
  parseIdParam,
  parseListTemplatesQuery,
  parseUpdateTemplateBody,
} from '../../validation/tasks/tasks.js';
import {
  TASKS_BASE_PATH,
  type TasksRouteContext,
  replyWithBadId,
  replyWithTaskError,
} from './context.js';
import { serializeTaskTemplate } from './serialize.js';

/**
 * A venue's own list of the kinds of request it gets often
 * (docs/modules/tasks.md, "TaskTemplate"; the screens say "request
 * type"):
 *
 *   GET   .../tasks/templates                  ?includeInactive=true
 *   POST  .../tasks/templates                  { title, department, priority, dueInMinutes, sortOrder? }
 *   PATCH .../tasks/templates/:id              any of the same fields
 *   POST  .../tasks/templates/:id/deactivate   { reason? }
 *   POST  .../tasks/templates/:id/reactivate   { reason? }
 *
 * Reading the list is for everyone who adds a request; changing it asks
 * `tasks.setup`, which whoever runs the venue holds and the reception
 * does not (route-access.ts).
 *
 * A change changes no task: a task copied its words when it was made.
 * A deactivated template is offered to nobody and makes no task; the
 * list answers it only with `includeInactive=true`. A template added
 * without `sortOrder` goes last. Bodies are strict, and the venue is
 * the one in the path.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body, query or id
 *   404 - `task_template_not_found`, also for a template of another venue
 *   409 - `TaskTemplateTitleAlreadyExists` (another template of the
 *         venue has the title, deactivated ones included);
 *         `CannotUpdateInactiveTaskTemplate`
 */
const TEMPLATES = `${TASKS_BASE_PATH}/templates`;
const TEMPLATE = `${TEMPLATES}/:id`;

type Lifecycle = (
  db: Database,
  deps: Pick<TasksDeps, 'businessUnits' | 'clock'>,
  input: TaskTemplateLifecycleInput,
) => Promise<Result<TaskTemplate, TaskTemplateLifecycleError>>;

export function registerTemplateRoutes(app: FastifyInstance, ctx: TasksRouteContext): void {
  const preHandler = ctx.guard;
  const { userDb: db, deps } = ctx;

  app.get(TEMPLATES, { preHandler }, async (request, reply) => {
    const query = parseListTemplatesQuery(request.query);
    if (!isOk(query)) {
      return reply.code(400).send({ error: 'invalid_query', issues: query.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const templates = await withTenantTx(db, (tx) => listTaskTemplates(tx, unit.id, query.value));
    return reply.code(200).send({ templates: templates.map(serializeTaskTemplate) });
  });

  app.post(TEMPLATES, { preHandler }, async (request, reply) => {
    const body = parseCreateTemplateBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const made = await createTaskTemplate(db, deps, { businessUnitId: unit.id, ...body.value });
    if (!isOk(made)) return replyWithTaskError(reply, made.error);
    return reply.code(201).send(serializeTaskTemplate(made.value));
  });

  app.patch(TEMPLATE, { preHandler }, async (request, reply) => {
    const path = parseIdParam(request.params, parseTaskTemplateId);
    if (path.kind !== 'ok') return replyWithBadId(reply, 'task_template', path);
    const body = parseUpdateTemplateBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);
    const changed = await updateTaskTemplate(db, deps, {
      businessUnitId: unit.id,
      id: path.id,
      fields: body.value,
    });
    if (!isOk(changed)) return replyWithTaskError(reply, changed.error);
    return reply.code(200).send(serializeTaskTemplate(changed.value));
  });

  const lifecycle: [string, Lifecycle][] = [
    ['deactivate', deactivateTaskTemplate],
    ['reactivate', reactivateTaskTemplate],
  ];
  for (const [step, run] of lifecycle) {
    app.post(`${TEMPLATE}/${step}`, { preHandler }, async (request, reply) => {
      const path = parseIdParam(request.params, parseTaskTemplateId);
      if (path.kind !== 'ok') return replyWithBadId(reply, 'task_template', path);
      const body = parseLifecycleBody(request.body);
      if (!isOk(body)) {
        return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
      }
      const unit = guardedBusinessUnit(request);
      const moved = await run(db, deps, {
        businessUnitId: unit.id,
        id: path.id,
        ...(body.value.reason === undefined ? {} : { reason: body.value.reason }),
      });
      if (!isOk(moved)) return replyWithTaskError(reply, moved.error);
      return reply.code(200).send(serializeTaskTemplate(moved.value));
    });
  }
}
