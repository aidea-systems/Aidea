import {
  type BusinessUnitId,
  type Result,
  type StaffMemberId,
  type TaskId,
  err,
  getCurrentTenantContext,
  isOk,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import {
  TASK_CANCELLATION_REASON_MAX_LENGTH,
  type Task,
  type TaskStatus,
  type TaskStep,
  isOpenTask,
  isTextWithin,
  metadataWithStatusEvent,
  stepOutcome,
} from '../domain/task.js';
import {
  type TaskProgress,
  lockTaskById,
  writeTaskProgress,
} from '../infrastructure/repositories/task-repository.js';
import { type TaskWithDetails, type TaskWorker, isWithinReach, withDetails } from './read-tasks.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TasksDeps } from './tasks-deps.js';

type Deps = Pick<TasksDeps, 'clock' | 'businessUnits' | 'staff'>;

export type TaskNotFoundError = { kind: 'TaskNotFound'; id: TaskId };

/** The step cannot be taken on a task in this status. */
export type TaskStepNotAllowedError = {
  kind: 'TaskStepNotAllowed';
  id: TaskId;
  step: TaskStep | 'assign';
  status: TaskStatus;
};

export type TaskStepError = BusinessUnitGateError | TaskNotFoundError | TaskStepNotAllowedError;

/**
 *   - `StaffMemberNotAtVenue`: the person named does not work at this
 *     venue, or not any more.
 */
export type AssignTaskError =
  | TaskStepError
  | { kind: 'StaffMemberNotAtVenue'; staffMemberId: StaffMemberId };

export type CancelTaskError = TaskStepError | { kind: 'InvalidCancellationReason' };

/** Which task, and when a person doing the work asks, who they are. */
export type TaskStepInput = {
  businessUnitId: BusinessUnitId;
  taskId: TaskId;
  /**
   * With `as`, the step is a person's own (docs/modules/tasks.md, "A
   * person's own tasks"): only a task that is theirs, or nobody's and
   * of one of their departments, and such a task becomes theirs. Any
   * other task is not found to them.
   */
  as?: TaskWorker;
};

/**
 * Give a task to a staff member of the venue, or with `null` to nobody.
 * Only while it is still to do. The assignment is a name on the list: a
 * staff member is not a sign-in account.
 *
 * Tenant context required.
 */
export async function assignTask(
  db: Database,
  deps: Deps,
  input: { businessUnitId: BusinessUnitId; taskId: TaskId; staffMemberId: StaffMemberId | null },
): Promise<Result<TaskWithDetails, AssignTaskError>> {
  const { businessUnitId, taskId, staffMemberId } = input;
  type Outcome = Result<TaskWithDetails, AssignTaskError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);
    const task = await lockTaskById(tx, businessUnitId, taskId);
    if (task === null) return err({ kind: 'TaskNotFound', id: taskId });
    if (!isOpenTask(task)) {
      return err({ kind: 'TaskStepNotAllowed', id: taskId, step: 'assign', status: task.status });
    }
    if (staffMemberId !== null) {
      // Also what keeps the assignee in the tenant: the foreign key does not go through RLS.
      const people = await deps.staff.listStaffAtUnit(tx, businessUnitId);
      if (!people.some((person) => person.id === staffMemberId)) {
        return err({ kind: 'StaffMemberNotAtVenue', staffMemberId });
      }
    }
    const assigned =
      task.assigneeStaffMemberId === staffMemberId
        ? task
        : await writeTaskProgress(tx, taskId, { assigneeStaffMemberId: staffMemberId });
    return ok(await detailsOf(tx, deps, businessUnitId, assigned));
  });
}

/**
 * Say that work on a task has begun: `open` becomes `in-progress`.
 * Asked again, nothing changes.
 *
 * Tenant context required.
 */
export function startTask(
  db: Database,
  deps: Deps,
  input: TaskStepInput,
): Promise<Result<TaskWithDetails, TaskStepError>> {
  return takeStep(db, deps, input, 'start');
}

/**
 * Say that a task is done, from `open` or `in-progress`. Who said so is
 * the signed-in user. Asked again, nothing changes.
 *
 * Tenant context required.
 */
export function completeTask(
  db: Database,
  deps: Deps,
  input: TaskStepInput,
): Promise<Result<TaskWithDetails, TaskStepError>> {
  return takeStep(db, deps, input, 'complete');
}

/**
 * Open a finished task again: `done` becomes `open`, and when it was
 * started and finished is cleared. It keeps its assignee. A task that
 * is still to do is answered as it is.
 *
 * Tenant context required.
 */
export function reopenTask(
  db: Database,
  deps: Deps,
  input: { businessUnitId: BusinessUnitId; taskId: TaskId },
): Promise<Result<TaskWithDetails, TaskStepError>> {
  return takeStep(db, deps, input, 'reopen');
}

/**
 * Cancel a task that should not be done, with a reason (already
 * trimmed, 1 to 200 characters). Final: a cancelled task does not
 * change again. A finished task is not cancelled; open it again first.
 * Asked again, nothing changes and the first reason stays.
 *
 * Tenant context required.
 */
export async function cancelTask(
  db: Database,
  deps: Deps,
  input: { businessUnitId: BusinessUnitId; taskId: TaskId; reason: string },
): Promise<Result<TaskWithDetails, CancelTaskError>> {
  if (!isTextWithin(input.reason, TASK_CANCELLATION_REASON_MAX_LENGTH)) {
    return err({ kind: 'InvalidCancellationReason' });
  }
  return takeStep(db, deps, input, 'cancel', input.reason);
}

/**
 * The one way a task's status moves. Locks the task's row, so two
 * steps on one task happen in turn; every rule is asked under that
 * lock.
 */
async function takeStep(
  db: Database,
  deps: Deps,
  input: TaskStepInput,
  step: TaskStep,
  reason?: string,
): Promise<Result<TaskWithDetails, TaskStepError>> {
  const { businessUnitId, taskId, as: worker } = input;
  const { userId } = getCurrentTenantContext();
  type Outcome = Result<TaskWithDetails, TaskStepError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);
    const task = await lockTaskById(tx, businessUnitId, taskId);
    if (task === null) return err({ kind: 'TaskNotFound', id: taskId });
    if (worker !== undefined) {
      // Someone else's task, or another department's, is not there for them.
      const people = await deps.staff.listStaffAtUnit(tx, businessUnitId);
      const worksHere = people.some((person) => person.id === worker.staffMemberId);
      if (!worksHere || !isWithinReach(task, worker)) {
        return err({ kind: 'TaskNotFound', id: taskId });
      }
    }

    const outcome = stepOutcome(task.status, step);
    if (outcome.kind === 'refused') {
      return err({ kind: 'TaskStepNotAllowed', id: taskId, step, status: task.status });
    }
    // A task nobody has becomes the task of whoever does the work on it.
    const taken: TaskProgress =
      worker !== undefined && task.assigneeStaffMemberId === null && isOpenTask(task)
        ? { assigneeStaffMemberId: worker.staffMemberId }
        : {};
    if (outcome.kind === 'same') {
      const same =
        taken.assigneeStaffMemberId === undefined
          ? task
          : await writeTaskProgress(tx, taskId, taken);
      return ok(await detailsOf(tx, deps, businessUnitId, same));
    }

    const now = deps.clock();
    const moved = await writeTaskProgress(tx, taskId, {
      ...taken,
      ...progressTo(outcome.to, now, userId, reason),
      metadata: metadataWithStatusEvent(task.metadata, { status: outcome.to, at: now, by: userId }),
    });
    return ok(await detailsOf(tx, deps, businessUnitId, moved));
  });
}

/** What moving to a status writes, beside the status itself. */
function progressTo(to: TaskStatus, now: Date, userId: string, reason?: string): TaskProgress {
  switch (to) {
    case 'in-progress':
      return { status: to, startedAt: now };
    case 'done':
      return { status: to, completedAt: now, completedBy: userId };
    case 'open':
      // Open again: as if it had not been started or finished.
      return { status: to, startedAt: null, completedAt: null, completedBy: null };
    case 'cancelled':
      if (reason === undefined) throw new Error('progressTo: a task is cancelled with a reason');
      return { status: to, cancelledAt: now, cancelledBy: userId, cancellationReason: reason };
  }
}

async function detailsOf(
  tx: TenantTx,
  deps: Pick<TasksDeps, 'staff'>,
  businessUnitId: BusinessUnitId,
  task: Task,
): Promise<TaskWithDetails> {
  const [detailed] = await withDetails(tx, deps, businessUnitId, [task]);
  if (detailed === undefined) throw new Error(`task ${task.id}: its details are missing`);
  return detailed;
}
