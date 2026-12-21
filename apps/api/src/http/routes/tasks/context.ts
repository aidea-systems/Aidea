import type { ModuleRegistry } from '@bi/core';
import type { Database } from '@bi/db';
import type {
  AcknowledgeHandoverNoteError,
  AssignTaskError,
  CancelTaskError,
  CreateTaskError,
  CreateTaskTemplateError,
  TaskStepError,
  TaskTemplateLifecycleError,
  TasksDeps,
  UpdateTaskTemplateError,
  WriteHandoverNoteError,
} from '@bi/tasks';
import type { FastifyReply, preHandlerAsyncHookHandler } from 'fastify';
import type { ResolveAboutError } from '../../lib/task-subjects.js';

/**
 * What the task route files share. Kept in its own file, with no
 * imports from the other route files, so that `tasks.ts` can import
 * them and they can import this without a cycle: `BASE` paths are
 * computed when a route file loads, and a cycle would read this
 * constant before it exists.
 */
export const TASKS_BASE_PATH = '/v1/business-units/:unitId/tasks';

/** Handed to each route file by the plugin in `tasks.ts`. */
export type TasksRouteContext = {
  userDb: Database;
  deps: TasksDeps;
  /** The module registry: what a task is about belongs to a module that must be on. */
  modules: ModuleRegistry;
  /** The `preHandler` every task route carries. */
  guard: preHandlerAsyncHookHandler;
};

/** Every error a task route can answer with: the services', and those of what a task is about. */
export type TaskRouteError =
  | CreateTaskError
  | AssignTaskError
  | CancelTaskError
  | TaskStepError
  | ResolveAboutError
  | WriteHandoverNoteError
  | AcknowledgeHandoverNoteError
  | CreateTaskTemplateError
  | UpdateTaskTemplateError
  | TaskTemplateLifecycleError;

/**
 * The status each error answers with, and its snake-case code where the
 * kind itself is not what goes out. Keyed by every kind, so a new error
 * does not compile until it has a line here.
 *
 *   400 - the request itself is wrong (the schema catches most of it
 *         before a service runs; these are for completeness)
 *   403 - a link the caller may not make, or to a module that is off
 *   404 - nothing by that id in this business unit
 *   409 - the request is well formed and cannot be done as things stand
 */
const ANSWERS: Record<TaskRouteError['kind'], { status: number; error?: string }> = {
  // The guard has already answered 404 for a unit that does not exist,
  // so this means it vanished in between.
  BusinessUnitNotFound: { status: 404, error: 'business_unit_not_found' },
  BusinessUnitInactive: { status: 409 },

  TaskNotFound: { status: 404, error: 'task_not_found' },
  HandoverNoteNotFound: { status: 404, error: 'handover_note_not_found' },
  TaskTemplateNotFound: { status: 404, error: 'task_template_not_found' },
  AboutNotFound: { status: 404, error: 'about_not_found' },

  InvalidClientRequestId: { status: 400, error: 'invalid_client_request_id' },
  InvalidTaskTitle: { status: 400 },
  InvalidTaskDetail: { status: 400 },
  InvalidDueInMinutes: { status: 400 },
  InvalidSortOrder: { status: 400 },
  InvalidCancellationReason: { status: 400 },
  InvalidHandoverShift: { status: 400 },
  InvalidHandoverText: { status: 400 },
  DuplicateAboutKind: { status: 400 },
  InvalidAboutId: { status: 400, error: 'invalid_about_id' },

  // The shapes the module guard and the access check answer with.
  ModuleNotEnabled: { status: 403, error: 'module_not_enabled' },
  NotPermitted: { status: 403, error: 'not_permitted' },

  TaskTemplateInactive: { status: 409 },
  TaskTemplateTitleAlreadyExists: { status: 409 },
  CannotUpdateInactiveTaskTemplate: { status: 409 },
  StaffMemberNotAtVenue: { status: 409 },
  TaskStepNotAllowed: { status: 409 },
  ReservationNotCurrent: { status: 409 },
  ReservationNotInRoom: { status: 409 },
};

/**
 * Answer an error: its kind as `error` (or its snake-case code), with
 * its fields beside it.
 */
export function replyWithTaskError(reply: FastifyReply, e: TaskRouteError): FastifyReply {
  const answer = ANSWERS[e.kind];
  return reply.code(answer.status).send({ ...e, error: answer.error ?? e.kind });
}

/** A path id that is malformed: 400, naming the entity. */
export function replyWithBadId(
  reply: FastifyReply,
  entity: string,
  path: { kind: 'invalid_path_param' } | { kind: 'invalid_id'; details: unknown },
): FastifyReply {
  if (path.kind === 'invalid_path_param') {
    return reply.code(400).send({ error: 'invalid_path_param' });
  }
  return reply.code(400).send({ error: `invalid_${entity}_id`, details: path.details });
}
