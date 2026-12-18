import { type BusinessUnitId, type Result, err, getCurrentTenantContext, isOk, ok } from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import type { Department } from '@bi/org-api';
import type { TaskTemplate } from '../domain/task-template.js';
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
} from '../infrastructure/repositories/task-template-repository.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TasksDeps } from './tasks-deps.js';

/** `title` must already be trimmed. `sortOrder` defaults to 0. */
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
 * templates.
 *
 * Tenant context required.
 */
export async function createTaskTemplate(
  db: Database,
  deps: Pick<TasksDeps, 'businessUnits'>,
  input: CreateTaskTemplateInput,
): Promise<Result<TaskTemplate, CreateTaskTemplateError>> {
  const sortOrder = input.sortOrder ?? 0;
  if (!isTextWithin(input.title, TASK_TITLE_MAX_LENGTH)) return err({ kind: 'InvalidTaskTitle' });
  if (!isDueInMinutes(input.dueInMinutes)) {
    return err({ kind: 'InvalidDueInMinutes', dueInMinutes: input.dueInMinutes });
  }
  if (!Number.isInteger(sortOrder) || sortOrder < 0) {
    return err({ kind: 'InvalidSortOrder', sortOrder });
  }
  const { tenantId } = getCurrentTenantContext();
  type Outcome = Result<TaskTemplate, CreateTaskTemplateError>;
  try {
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, input.businessUnitId);
      if (!isOk(gate)) return err(gate.error);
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

/** A venue's active templates, in the order they are offered. */
export function listTaskTemplates(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<TaskTemplate[]> {
  return listActiveTaskTemplates(tx, businessUnitId);
}
