import {
  type BusinessUnitId,
  type Result,
  type StaffMemberId,
  type TaskTemplateId,
  err,
  getCurrentTenantContext,
  isOk,
  isValidUuid,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { Department } from '@bi/org-api';
import { type TaskLink, hasDuplicateKind, isWellFormedTaskLink } from '../domain/task-link.js';
import {
  TASK_DETAIL_MAX_LENGTH,
  TASK_TITLE_MAX_LENGTH,
  type TaskPriority,
  type TaskSource,
  isDueInMinutes,
  isTextWithin,
  metadataWithStatusEvent,
} from '../domain/task.js';
import {
  findTaskByClientRequestId,
  insertTask,
  isTaskClientRequestUniqueViolation,
} from '../infrastructure/repositories/task-repository.js';
import { findTaskTemplateById } from '../infrastructure/repositories/task-template-repository.js';
import { type TaskWithDetails, withDetails } from './read-tasks.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TasksDeps } from './tasks-deps.js';

/** What the task is: one of the venue's templates, or said in full. Strings must already be trimmed. */
export type TaskContent =
  | { readonly templateId: TaskTemplateId }
  | {
      readonly title: string;
      readonly department: Department;
      readonly priority: TaskPriority;
      /** How long from now the task is due. */
      readonly dueInMinutes: number;
    };

export type CreateTaskInput = {
  businessUnitId: BusinessUnitId;
  /** A UUID the client makes once per form. A second request with it makes no second task. */
  clientRequestId: string;
  what: TaskContent;
  /** Anything more, in words; already trimmed. */
  detail?: string;
  /** `manual` unless said otherwise. */
  source?: TaskSource;
  /** Give it to someone at once. Without it the task is offered to its department. */
  assigneeStaffMemberId?: StaffMemberId;
  /**
   * What the task is about. **The caller has checked that each thing
   * exists and may be linked** (ADR 0028, decision 3); here only the
   * shape is looked at, and a malformed link is the caller's bug.
   */
  links?: readonly TaskLink[];
};

/**
 *   - `TaskTemplateNotFound` / `TaskTemplateInactive`: the template is
 *     not one of this venue's, or is no longer offered.
 *   - `StaffMemberNotAtVenue`: the person named does not work at this
 *     venue, or not any more.
 */
export type CreateTaskError =
  | BusinessUnitGateError
  | { kind: 'InvalidClientRequestId' }
  | { kind: 'TaskTemplateNotFound'; id: TaskTemplateId }
  | { kind: 'TaskTemplateInactive'; id: TaskTemplateId }
  | { kind: 'InvalidTaskTitle' }
  | { kind: 'InvalidTaskDetail' }
  | { kind: 'InvalidDueInMinutes'; dueInMinutes: number }
  | { kind: 'StaffMemberNotAtVenue'; staffMemberId: StaffMemberId };

/** The task, and whether this request made it or an earlier one with the same id did. */
export type CreatedTask = TaskWithDetails & { readonly repeated: boolean };

/**
 * Add a task (docs/modules/tasks.md, "Task"). It is made `open`, due
 * the given minutes from now by the server's clock, for the template's
 * department or the one named.
 *
 * Safe to repeat: a `clientRequestId` this business unit has seen
 * returns the task it made, with `repeated: true`, and does nothing
 * else; the request is not compared with the original. Two copies that
 * race make one task.
 *
 * Tenant context required. `err` means nothing was written.
 */
export async function createTask(
  db: Database,
  deps: Pick<TasksDeps, 'clock' | 'businessUnits' | 'staff'>,
  input: CreateTaskInput,
): Promise<Result<CreatedTask, CreateTaskError>> {
  const { businessUnitId, clientRequestId, what } = input;
  const links = input.links ?? [];
  if (!links.every(isWellFormedTaskLink) || hasDuplicateKind(links)) {
    // A programming error, not a request's: the caller builds the links.
    throw new Error('createTask: a link is malformed, or two links have the same kind');
  }
  if (!isValidUuid(clientRequestId)) return err({ kind: 'InvalidClientRequestId' });
  if (input.detail !== undefined && !isTextWithin(input.detail, TASK_DETAIL_MAX_LENGTH)) {
    return err({ kind: 'InvalidTaskDetail' });
  }
  const { tenantId, userId } = getCurrentTenantContext();

  type Outcome = Result<CreatedTask, CreateTaskError>;
  const attempt = () =>
    withTenantTx(db, async (tx): Promise<Outcome> => {
      const earlier = await findTaskByClientRequestId(tx, businessUnitId, clientRequestId);
      if (earlier !== null) {
        const [detailed] = await withDetails(tx, deps, businessUnitId, [earlier]);
        if (detailed === undefined) throw new Error('createTask: the earlier task has no details');
        return ok({ ...detailed, repeated: true });
      }

      const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
      if (!isOk(gate)) return err(gate.error);

      let content: {
        title: string;
        department: Department;
        priority: TaskPriority;
        dueInMinutes: number;
        templateId: TaskTemplateId | null;
      };
      if ('templateId' in what) {
        const template = await findTaskTemplateById(tx, businessUnitId, what.templateId);
        if (template === null) return err({ kind: 'TaskTemplateNotFound', id: what.templateId });
        if (!template.isActive) return err({ kind: 'TaskTemplateInactive', id: what.templateId });
        content = {
          title: template.title,
          department: template.department,
          priority: template.priority,
          dueInMinutes: template.dueInMinutes,
          templateId: template.id,
        };
      } else {
        if (!isTextWithin(what.title, TASK_TITLE_MAX_LENGTH)) {
          return err({ kind: 'InvalidTaskTitle' });
        }
        if (!isDueInMinutes(what.dueInMinutes)) {
          return err({ kind: 'InvalidDueInMinutes', dueInMinutes: what.dueInMinutes });
        }
        content = { ...what, templateId: null };
      }

      const assignee = input.assigneeStaffMemberId ?? null;
      if (assignee !== null) {
        // Also what keeps the assignee in the tenant: the foreign key does not go through RLS.
        const people = await deps.staff.listStaffAtUnit(tx, businessUnitId);
        if (!people.some((person) => person.id === assignee)) {
          return err({ kind: 'StaffMemberNotAtVenue', staffMemberId: assignee });
        }
      }

      const now = deps.clock();
      const task = await insertTask(
        tx,
        {
          tenantId,
          businessUnitId,
          title: content.title,
          detail: input.detail ?? null,
          department: content.department,
          priority: content.priority,
          source: input.source ?? 'manual',
          templateId: content.templateId,
          dueAt: new Date(now.getTime() + content.dueInMinutes * 60_000),
          assigneeStaffMemberId: assignee,
          clientRequestId,
          metadata: metadataWithStatusEvent({}, { status: 'open', at: now, by: userId }),
          createdBy: userId,
        },
        links,
      );
      const [detailed] = await withDetails(tx, deps, businessUnitId, [task]);
      if (detailed === undefined) throw new Error('createTask: the new task has no details');
      return ok({ ...detailed, repeated: false });
    });

  try {
    return await attempt();
  } catch (e) {
    // A copy of this request got in between the look and the insert.
    // Its task is there now: the second look finds it.
    if (isTaskClientRequestUniqueViolation(e)) return attempt();
    throw e;
  }
}
