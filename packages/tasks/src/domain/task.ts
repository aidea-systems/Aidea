import type { BusinessUnitId, StaffMemberId, TaskId, TaskTemplateId } from '@bi/core';
import { type Department, isDepartment } from '@bi/org-api';
import {
  TASK_PRIORITIES,
  TASK_SOURCES,
  TASK_STATUSES,
  type tasks,
} from '../infrastructure/db/tables/tasks.js';

export { TASK_PRIORITIES, TASK_SOURCES, TASK_STATUSES };
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export type TaskStatus = (typeof TASK_STATUSES)[number];
export type TaskSource = (typeof TASK_SOURCES)[number];

/**
 * Longest title of a task and of a template: the frontend's bound.
 * Paired with the DB CHECKs `tasks_title_check` and
 * `task_templates_title_check` in migration 0000.
 */
export const TASK_TITLE_MAX_LENGTH = 80;

/** Longest detail of a task. Paired with the DB CHECK `tasks_detail_check`. */
export const TASK_DETAIL_MAX_LENGTH = 200;

/** Longest reason for cancelling. Paired with `tasks_cancellation_reason_check`. */
export const TASK_CANCELLATION_REASON_MAX_LENGTH = 200;

/**
 * The longest a task may be given: a week, in minutes. Paired with the
 * DB CHECK `task_templates_due_in_minutes_check`.
 */
export const TASK_DUE_IN_MINUTES_MAX = 7 * 24 * 60;

/**
 * How long maintenance has to deal with a fault, by its priority
 * (docs/modules/tasks.md, "A fault"): 4 hours when urgent, a day when
 * high, 3 days when normal, a week when low. The frontend's times for
 * a work order; placeholders until a hotel says its own.
 */
export const FAULT_DUE_IN_MINUTES: Readonly<Record<TaskPriority, number>> = {
  urgent: 4 * 60,
  high: 24 * 60,
  normal: 3 * 24 * 60,
  low: 7 * 24 * 60,
};

/** One change of a task's status: which, when, and the signed-in user who made it. */
export type TaskStatusEvent = {
  readonly status: TaskStatus;
  readonly at: Date;
  readonly by: string;
};

/**
 * Domain shape of a Task row: one piece of work for a department of a
 * venue (docs/modules/tasks.md, "Task").
 *
 * `completedBy`, `cancelledBy` and `createdBy` are signed-in users'
 * ids. The assignee is a staff member, a name on the list, and not the
 * one who is recorded as having said the task is done.
 */
export type Task = {
  readonly id: TaskId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly title: string;
  /** Anything more, in words. Shown to the whole department. */
  readonly detail: string | null;
  readonly department: Department;
  readonly priority: TaskPriority;
  readonly source: TaskSource;
  /** The template it was made from, if any. */
  readonly templateId: TaskTemplateId | null;
  readonly status: TaskStatus;
  readonly dueAt: Date;
  readonly assigneeStaffMemberId: StaffMemberId | null;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly completedBy: string | null;
  readonly cancelledAt: Date | null;
  readonly cancelledBy: string | null;
  readonly cancellationReason: string | null;
  readonly clientRequestId: string;
  /** Every change of status, oldest first. */
  readonly statusHistory: readonly TaskStatusEvent[];
  readonly metadata: Record<string, unknown>;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** Still to do. */
export const isOpenTask = (task: Pick<Task, 'status'>): boolean =>
  task.status === 'open' || task.status === 'in-progress';

/** Past its due time and still to do. Worked out when asked; stored nowhere. */
export const isOverdue = (task: Pick<Task, 'status' | 'dueAt'>, now: Date): boolean =>
  isOpenTask(task) && task.dueAt.getTime() < now.getTime();

/** A step someone takes on a task after it was added. */
export type TaskStep = 'start' | 'complete' | 'reopen' | 'cancel';

/**
 * What a step does to a task in a given status
 * (docs/modules/tasks.md, "Statuses"). Pure.
 *
 *   - `move`: the task goes to another status;
 *   - `same`: the step was already taken, or there is nothing for it to
 *     do; nothing changes and the task is answered as it is;
 *   - `refused`: the step cannot be taken from here.
 */
export function stepOutcome(
  status: TaskStatus,
  step: TaskStep,
): { kind: 'move'; to: TaskStatus } | { kind: 'same' } | { kind: 'refused' } {
  switch (step) {
    case 'start':
      if (status === 'open') return { kind: 'move', to: 'in-progress' };
      return status === 'in-progress' ? { kind: 'same' } : { kind: 'refused' };
    case 'complete':
      if (status === 'open' || status === 'in-progress') return { kind: 'move', to: 'done' };
      return status === 'done' ? { kind: 'same' } : { kind: 'refused' };
    case 'reopen':
      // Opening again undoes "done". A task that is still to do has nothing to undo.
      if (status === 'done') return { kind: 'move', to: 'open' };
      return status === 'cancelled' ? { kind: 'refused' } : { kind: 'same' };
    case 'cancel':
      if (status === 'open' || status === 'in-progress') return { kind: 'move', to: 'cancelled' };
      return status === 'cancelled' ? { kind: 'same' } : { kind: 'refused' };
  }
}

/** Is this already trimmed, not empty and no longer than `max`? */
export const isTextWithin = (value: string, max: number): boolean =>
  value === value.trim() && value.length >= 1 && value.length <= max;

/** Is this a whole number of minutes a task may be given? */
export const isDueInMinutes = (value: number): boolean =>
  Number.isInteger(value) && value >= 1 && value <= TASK_DUE_IN_MINUTES_MAX;

/**
 * The status history kept under `metadata.status_history`, parsed
 * structurally (ADR 0014): a malformed entry is a programming error and
 * throws.
 */
export function statusHistoryOf(metadata: Record<string, unknown>): TaskStatusEvent[] {
  const raw = metadata.status_history;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('task: metadata.status_history is not a list');
  return raw.map((entry: unknown): TaskStatusEvent => {
    if (typeof entry !== 'object' || entry === null) {
      throw new Error('task: a status_history entry is not an object');
    }
    const { status, at, by } = entry as Record<string, unknown>;
    const known = TASK_STATUSES.find((s) => s === status);
    if (known === undefined || typeof at !== 'string' || typeof by !== 'string') {
      throw new Error('task: a status_history entry is malformed');
    }
    const moment = new Date(at);
    if (Number.isNaN(moment.getTime())) {
      throw new Error('task: a status_history entry has no valid time');
    }
    return { status: known, at: moment, by };
  });
}

/**
 * The metadata with one more status event at the end of its history.
 * jsonb is replaced whole (ADR 0013), so this builds the full new
 * value.
 */
export function metadataWithStatusEvent(
  metadata: Record<string, unknown>,
  event: TaskStatusEvent,
): Record<string, unknown> {
  const history = Array.isArray(metadata.status_history) ? metadata.status_history : [];
  return {
    ...metadata,
    status_history: [
      ...history,
      { status: event.status, at: event.at.toISOString(), by: event.by },
    ],
  };
}

export function rowToTask(row: typeof tasks.$inferSelect): Task {
  const priority = TASK_PRIORITIES.find((p) => p === row.priority);
  const status = TASK_STATUSES.find((s) => s === row.status);
  const source = TASK_SOURCES.find((s) => s === row.source);
  if (
    !isDepartment(row.department) ||
    priority === undefined ||
    status === undefined ||
    source === undefined
  ) {
    // The table's CHECKs say otherwise.
    throw new Error(`task ${row.id}: a column holds a value its CHECK should have refused`);
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    title: row.title,
    detail: row.detail,
    department: row.department,
    priority,
    source,
    templateId: row.templateId,
    status,
    dueAt: row.dueAt,
    assigneeStaffMemberId: row.assigneeStaffMemberId,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    completedBy: row.completedBy,
    cancelledAt: row.cancelledAt,
    cancelledBy: row.cancelledBy,
    cancellationReason: row.cancellationReason,
    clientRequestId: row.clientRequestId,
    statusHistory: statusHistoryOf(row.metadata),
    metadata: row.metadata,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
