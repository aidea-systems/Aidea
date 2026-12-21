/**
 * The tasks module: pieces of work for the departments of a venue.
 * See docs/modules/tasks.md and ADR 0028.
 *
 * Only `apps/api` imports this package. No other module calls `tasks`
 * yet, so there is no `@bi/tasks-api`.
 */

export { TASKS_MODULE_KEY, tasksModule } from './module.js';
export { tasksMigrations } from './infrastructure/db/module-migrations.js';

export {
  FAULT_DUE_IN_MINUTES,
  TASK_CANCELLATION_REASON_MAX_LENGTH,
  TASK_DETAIL_MAX_LENGTH,
  TASK_DUE_IN_MINUTES_MAX,
  TASK_PRIORITIES,
  TASK_SOURCES,
  TASK_STATUSES,
  TASK_TITLE_MAX_LENGTH,
  type Task,
  type TaskPriority,
  type TaskSource,
  type TaskStatus,
  type TaskStatusEvent,
  type TaskStep,
  isOpenTask,
  isOverdue,
  stepOutcome,
} from './domain/task.js';
export type { TaskTemplate, UpdatableTaskTemplateFields } from './domain/task-template.js';
export {
  HANDOVER_SHIFT_MAX_LENGTH,
  HANDOVER_TEXT_MAX_LENGTH,
  type HandoverNote,
  type HandoverReach,
  isAcknowledged,
  reachCovers,
} from './domain/handover-note.js';
export {
  TASK_LINK_KIND_MAX_LENGTH,
  TASK_LINK_KIND_PATTERN,
  TASK_LINK_LABEL_MAX_LENGTH,
  type TaskLink,
  type TaskSubject,
  isWellFormedTaskLink,
} from './domain/task-link.js';

export type { TasksDeps } from './services/tasks-deps.js';
export type { BusinessUnitGateError } from './services/require-active-business-unit.js';
export {
  type CreateTaskTemplateError,
  type CreateTaskTemplateInput,
  type TaskTemplateLifecycleError,
  type TaskTemplateLifecycleInput,
  type TaskTemplateNotFoundError,
  type UpdateTaskTemplateError,
  type UpdateTaskTemplateInput,
  createTaskTemplate,
  deactivateTaskTemplate,
  listTaskTemplates,
  reactivateTaskTemplate,
  updateTaskTemplate,
} from './services/task-templates.js';
export {
  type CreateTaskError,
  type CreateTaskInput,
  type CreatedTask,
  type TaskContent,
  createTask,
} from './services/create-task.js';
export { type ReportFaultInput, reportFault } from './services/report-fault.js';
export {
  type AcknowledgeHandoverNoteError,
  type AcknowledgeHandoverNoteInput,
  type WriteHandoverNoteError,
  type WriteHandoverNoteInput,
  type WrittenHandoverNote,
  acknowledgeHandoverNote,
  listHandoverNotes,
  writeHandoverNote,
} from './services/handover-notes.js';
export {
  type AssignTaskError,
  type CancelTaskError,
  type TaskNotFoundError,
  type TaskStepError,
  type TaskStepInput,
  type TaskStepNotAllowedError,
  assignTask,
  cancelTask,
  completeTask,
  reopenTask,
  startTask,
} from './services/task-steps.js';
export {
  type MyTasks,
  type TaskWithDetails,
  type TaskWorker,
  findTaskDetails,
  inListOrder,
  isWithinReach,
  listTasks,
  readMyTasks,
} from './services/read-tasks.js';
