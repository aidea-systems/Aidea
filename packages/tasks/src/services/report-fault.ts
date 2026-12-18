import type { BusinessUnitId, Result } from '@bi/core';
import type { Database } from '@bi/db';
import type { TaskLink } from '../domain/task-link.js';
import { FAULT_DUE_IN_MINUTES, type TaskPriority } from '../domain/task.js';
import { type CreateTaskError, type CreatedTask, createTask } from './create-task.js';
import type { TasksDeps } from './tasks-deps.js';

export type ReportFaultInput = {
  businessUnitId: BusinessUnitId;
  /** A UUID the client makes once per form. A second request with it makes no second fault. */
  clientRequestId: string;
  /** What is wrong, in a few words; already trimmed. */
  title: string;
  /** Anything more, in words; already trimmed. */
  detail?: string;
  priority: TaskPriority;
  /** What the fault is about (a room). Checked by the caller, as for every task. */
  links?: readonly TaskLink[];
};

/**
 * Report a fault: something is broken (docs/modules/tasks.md, "A
 * fault"; ADR 0028, "Faults"). A fault is a task for the maintenance
 * department whose source is `maintenance`, due by its priority
 * (`FAULT_DUE_IN_MINUTES`). It is offered to that department and taken
 * by whoever starts it.
 *
 * Everything `createTask` promises holds: safe to repeat, `err` means
 * nothing was written.
 *
 * Tenant context required.
 */
export function reportFault(
  db: Database,
  deps: Pick<TasksDeps, 'clock' | 'businessUnits' | 'staff'>,
  input: ReportFaultInput,
): Promise<Result<CreatedTask, CreateTaskError>> {
  return createTask(db, deps, {
    businessUnitId: input.businessUnitId,
    clientRequestId: input.clientRequestId,
    what: {
      title: input.title,
      department: 'maintenance',
      priority: input.priority,
      dueInMinutes: FAULT_DUE_IN_MINUTES[input.priority],
    },
    ...(input.detail === undefined ? {} : { detail: input.detail }),
    source: 'maintenance',
    ...(input.links === undefined ? {} : { links: input.links }),
  });
}
