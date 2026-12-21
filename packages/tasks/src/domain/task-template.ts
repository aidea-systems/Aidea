import type { BusinessUnitId, TaskTemplateId } from '@bi/core';
import { type Department, isDepartment } from '@bi/org-api';
import type { taskTemplates } from '../infrastructure/db/tables/task-templates.js';
import { TASK_PRIORITIES, type TaskPriority } from './task.js';

/**
 * Domain shape of a TaskTemplate row: a kind of request a venue gets
 * often (docs/modules/tasks.md, "TaskTemplate"). The screens call it a
 * request type. A task made from one copies its title, department,
 * priority and due time.
 */
export type TaskTemplate = {
  readonly id: TaskTemplateId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly title: string;
  readonly department: Department;
  readonly priority: TaskPriority;
  /** How long after it is asked a task made from this is due. */
  readonly dueInMinutes: number;
  readonly sortOrder: number;
  readonly metadata: Record<string, unknown>;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * What can be changed on a template after it is made (ADR 0013). The
 * venue is create-only. Changing a template changes no task: a task
 * copied these when it was made.
 */
export type UpdatableTaskTemplateFields = {
  /** Already trimmed. */
  title: string;
  department: Department;
  priority: TaskPriority;
  dueInMinutes: number;
  sortOrder: number;
};

export function rowToTaskTemplate(row: typeof taskTemplates.$inferSelect): TaskTemplate {
  const priority = TASK_PRIORITIES.find((p) => p === row.priority);
  if (!isDepartment(row.department) || priority === undefined) {
    // The table's CHECKs say otherwise.
    throw new Error(
      `task template ${row.id}: a column holds a value its CHECK should have refused`,
    );
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    title: row.title,
    department: row.department,
    priority,
    dueInMinutes: row.dueInMinutes,
    sortOrder: row.sortOrder,
    metadata: row.metadata,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
