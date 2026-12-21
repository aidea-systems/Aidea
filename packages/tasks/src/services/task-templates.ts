import {
  type BusinessUnitId,
  type LifecycleHistoryEntry,
  type Result,
  type TaskTemplateId,
  buildMetadataWithLifecycleEntry,
  err,
  getCurrentTenantContext,
  isOk,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import type { Department } from '@bi/org-api';
import type { TaskTemplate, UpdatableTaskTemplateFields } from '../domain/task-template.js';
import {
  TASK_TITLE_MAX_LENGTH,
  type TaskPriority,
  isDueInMinutes,
  isTextWithin,
} from '../domain/task.js';
import {
  insertTaskTemplate,
  isTaskTemplateTitleUniqueViolation,
  listActiveTaskTemplates,
  listAllTaskTemplates,
  lockTaskTemplateById,
  nextTaskTemplateSortOrder,
  updateTaskTemplateFields,
  writeTaskTemplateLifecycle,
} from '../infrastructure/repositories/task-template-repository.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TasksDeps } from './tasks-deps.js';

/**
 * `title` must already be trimmed. Without a `sortOrder` the template
 * goes after the venue's last, so it is offered at the end.
 */
export type CreateTaskTemplateInput = {
  businessUnitId: BusinessUnitId;
  title: string;
  department: Department;
  priority: TaskPriority;
  dueInMinutes: number;
  sortOrder?: number;
};

export type CreateTaskTemplateError =
  | BusinessUnitGateError
  | { kind: 'InvalidTaskTitle' }
  | { kind: 'InvalidDueInMinutes'; dueInMinutes: number }
  | { kind: 'InvalidSortOrder'; sortOrder: number }
  | { kind: 'TaskTemplateTitleAlreadyExists'; title: string };

/**
 * Create a template: a kind of request a venue gets often
 * (docs/modules/tasks.md, "TaskTemplate"). The title must be free in
 * that business unit, ignoring letter case and counting deactivated
 * templates. Given no order, it goes last.
 *
 * Tenant context required.
 */
export async function createTaskTemplate(
  db: Database,
  deps: Pick<TasksDeps, 'businessUnits'>,
  input: CreateTaskTemplateInput,
): Promise<Result<TaskTemplate, CreateTaskTemplateError>> {
  if (!isTextWithin(input.title, TASK_TITLE_MAX_LENGTH)) return err({ kind: 'InvalidTaskTitle' });
  if (!isDueInMinutes(input.dueInMinutes)) {
    return err({ kind: 'InvalidDueInMinutes', dueInMinutes: input.dueInMinutes });
  }
  if (input.sortOrder !== undefined && !isSortOrder(input.sortOrder)) {
    return err({ kind: 'InvalidSortOrder', sortOrder: input.sortOrder });
  }
  const { tenantId } = getCurrentTenantContext();
  type Outcome = Result<TaskTemplate, CreateTaskTemplateError>;
  try {
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, input.businessUnitId);
      if (!isOk(gate)) return err(gate.error);
      const sortOrder =
        input.sortOrder ?? (await nextTaskTemplateSortOrder(tx, input.businessUnitId));
      return ok(
        await insertTaskTemplate(tx, {
          tenantId,
          businessUnitId: input.businessUnitId,
          title: input.title,
          department: input.department,
          priority: input.priority,
          dueInMinutes: input.dueInMinutes,
          sortOrder,
        }),
      );
    });
  } catch (e) {
    if (isTaskTemplateTitleUniqueViolation(e)) {
      return err({ kind: 'TaskTemplateTitleAlreadyExists', title: input.title });
    }
    throw e;
  }
}

const isSortOrder = (value: number): boolean => Number.isInteger(value) && value >= 0;

export type TaskTemplateNotFoundError = { kind: 'TaskTemplateNotFound'; id: TaskTemplateId };

export type UpdateTaskTemplateInput = {
  businessUnitId: BusinessUnitId;
  id: TaskTemplateId;
  fields: Partial<UpdatableTaskTemplateFields>;
};

/**
 *   - `CannotUpdateInactiveTaskTemplate`: a deactivated template is
 *     not changed. Reactivate it first.
 *   - `TaskTemplateTitleAlreadyExists`: another template of the venue
 *     has that title, active or not.
 */
export type UpdateTaskTemplateError =
  | BusinessUnitGateError
  | TaskTemplateNotFoundError
  | { kind: 'CannotUpdateInactiveTaskTemplate'; id: TaskTemplateId }
  | { kind: 'InvalidTaskTitle' }
  | { kind: 'InvalidDueInMinutes'; dueInMinutes: number }
  | { kind: 'InvalidSortOrder'; sortOrder: number }
  | { kind: 'TaskTemplateTitleAlreadyExists'; title: string };

/**
 * Change a template per ADR 0013: any of `title` (already trimmed),
 * `department`, `priority`, `dueInMinutes` and `sortOrder`. No fields
 * answers the template as it is.
 *
 * **It changes no task.** A task copied its title, department, priority
 * and due time when it was made (docs/modules/tasks.md, "Task").
 *
 * The template is looked up within `businessUnitId`; a template of
 * another venue is not found. Its row is locked, so two changes at once
 * are applied one after the other.
 *
 * Tenant context required.
 */
export async function updateTaskTemplate(
  db: Database,
  deps: Pick<TasksDeps, 'businessUnits'>,
  input: UpdateTaskTemplateInput,
): Promise<Result<TaskTemplate, UpdateTaskTemplateError>> {
  const { businessUnitId, id, fields } = input;
  if (fields.title !== undefined && !isTextWithin(fields.title, TASK_TITLE_MAX_LENGTH)) {
    return err({ kind: 'InvalidTaskTitle' });
  }
  if (fields.dueInMinutes !== undefined && !isDueInMinutes(fields.dueInMinutes)) {
    return err({ kind: 'InvalidDueInMinutes', dueInMinutes: fields.dueInMinutes });
  }
  if (fields.sortOrder !== undefined && !isSortOrder(fields.sortOrder)) {
    return err({ kind: 'InvalidSortOrder', sortOrder: fields.sortOrder });
  }
  type Outcome = Result<TaskTemplate, UpdateTaskTemplateError>;
  try {
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
      if (!isOk(gate)) return err(gate.error);

      const template = await lockTaskTemplateById(tx, businessUnitId, id);
      if (template === null) return err({ kind: 'TaskTemplateNotFound', id });
      if (!template.isActive) return err({ kind: 'CannotUpdateInactiveTaskTemplate', id });

      await updateTaskTemplateFields(tx, id, fields);
      return ok(await reread(tx, businessUnitId, id));
    });
  } catch (e) {
    if (isTaskTemplateTitleUniqueViolation(e) && fields.title !== undefined) {
      return err({ kind: 'TaskTemplateTitleAlreadyExists', title: fields.title });
    }
    throw e;
  }
}

export type TaskTemplateLifecycleInput = {
  businessUnitId: BusinessUnitId;
  id: TaskTemplateId;
  reason?: string;
};

export type TaskTemplateLifecycleError = BusinessUnitGateError | TaskTemplateNotFoundError;

/**
 * Deactivate a template per ADR 0013: it is offered to nobody and makes
 * no task (`createTask` answers `TaskTemplateInactive`). The tasks made
 * from it stay as they are.
 *
 * Asked again it changes nothing and keeps the original
 * `deactivated_at`. A `reason`, when given, is appended to
 * `metadata.lifecycle_history` either way, with the moment by the
 * injected clock.
 */
export function deactivateTaskTemplate(
  db: Database,
  deps: Pick<TasksDeps, 'businessUnits' | 'clock'>,
  input: TaskTemplateLifecycleInput,
): Promise<Result<TaskTemplate, TaskTemplateLifecycleError>> {
  return moveLifecycle(db, deps, input, 'deactivate');
}

/** Reactivate a template: it is offered again. The mirror of `deactivateTaskTemplate`. */
export function reactivateTaskTemplate(
  db: Database,
  deps: Pick<TasksDeps, 'businessUnits' | 'clock'>,
  input: TaskTemplateLifecycleInput,
): Promise<Result<TaskTemplate, TaskTemplateLifecycleError>> {
  return moveLifecycle(db, deps, input, 'reactivate');
}

function moveLifecycle(
  db: Database,
  deps: Pick<TasksDeps, 'businessUnits' | 'clock'>,
  input: TaskTemplateLifecycleInput,
  event: LifecycleHistoryEntry['event'],
): Promise<Result<TaskTemplate, TaskTemplateLifecycleError>> {
  const { businessUnitId, id } = input;
  const wanted = event === 'reactivate';
  type Outcome = Result<TaskTemplate, TaskTemplateLifecycleError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);

    const template = await lockTaskTemplateById(tx, businessUnitId, id);
    if (template === null) return err({ kind: 'TaskTemplateNotFound', id });

    const reason = input.reason ?? null;
    const moves = template.isActive !== wanted;
    if (!moves && reason === null) return ok(template);

    const metadata = buildMetadataWithLifecycleEntry(template.metadata, {
      event,
      reason,
      occurredAt: deps.clock().toISOString(),
    });
    await writeTaskTemplateLifecycle(tx, id, moves ? wanted : null, metadata);
    return ok(await reread(tx, businessUnitId, id));
  });
}

async function reread(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: TaskTemplateId,
): Promise<TaskTemplate> {
  const template = await lockTaskTemplateById(tx, businessUnitId, id);
  if (template === null) throw new Error(`task template ${id} disappeared mid-transaction`);
  return template;
}

/**
 * A venue's templates in the order they are offered: `sort_order`,
 * then title. The active ones; with `includeInactive`, all of them.
 */
export function listTaskTemplates(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  options: { includeInactive?: boolean } = {},
): Promise<TaskTemplate[]> {
  return options.includeInactive === true
    ? listAllTaskTemplates(tx, businessUnitId)
    : listActiveTaskTemplates(tx, businessUnitId);
}
