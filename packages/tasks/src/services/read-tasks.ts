import {
  type BusinessUnitId,
  type StaffMemberId,
  type TaskId,
  localCalendarDateOf,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { Department } from '@bi/org-api';
import type { TaskLink, TaskSubject } from '../domain/task-link.js';
import { type Task, type TaskSource, isOpenTask } from '../domain/task.js';
import {
  findTaskById,
  listCurrentTasks,
  listLinksOfTasks,
  listTasksAbout,
} from '../infrastructure/repositories/task-repository.js';
import type { TasksDeps } from './tasks-deps.js';

/** How far back a finished or cancelled task is still on a venue's list. */
const LIST_REACH_MS = 7 * 24 * 60 * 60 * 1000;

/** A task as a list shows it: with what it is about and who has it. */
export type TaskWithDetails = {
  readonly task: Task;
  readonly links: readonly TaskLink[];
  /** The staff member it is given to, if they still work at the venue. */
  readonly assigneeName: string | null;
};

/** When a task stopped being something to do. */
const closedAt = (task: Task): number =>
  (task.completedAt ?? task.cancelledAt ?? task.updatedAt).getTime();

/**
 * The order a list shows tasks in: those still to do first, the soonest
 * due on top; then the rest, the newest first. Pure.
 */
export function inListOrder(tasks: readonly Task[]): Task[] {
  const open = tasks
    .filter(isOpenTask)
    .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime() || a.id.localeCompare(b.id));
  const closed = tasks
    .filter((task) => !isOpenTask(task))
    .sort((a, b) => closedAt(b) - closedAt(a) || a.id.localeCompare(b.id));
  return [...open, ...closed];
}

/** Each task with its links and its assignee's name, in the order given. */
export async function withDetails(
  tx: TenantTx,
  deps: Pick<TasksDeps, 'staff'>,
  businessUnitId: BusinessUnitId,
  tasks: readonly Task[],
): Promise<TaskWithDetails[]> {
  const links = await listLinksOfTasks(
    tx,
    tasks.map((task) => task.id),
  );
  const people = await deps.staff.listStaffAtUnit(tx, businessUnitId);
  const nameOf = new Map(people.map((person) => [person.id, person.name]));
  return tasks.map((task) => ({
    task,
    links: links.get(task.id) ?? [],
    assigneeName:
      task.assigneeStaffMemberId === null ? null : (nameOf.get(task.assigneeStaffMemberId) ?? null),
  }));
}

/**
 * A venue's tasks (docs/modules/tasks.md, "Reads"). Without `about`:
 * every task still to do, and those finished or cancelled in the last
 * seven days. With `about`: every task linked to that thing, whatever
 * its age. With `source`, of either list only the tasks that come from
 * there: a venue's faults are `source: 'maintenance'`. Not paged: both
 * lists are bounded by what they are.
 */
export async function listTasks(
  tx: TenantTx,
  deps: Pick<TasksDeps, 'clock' | 'staff'>,
  businessUnitId: BusinessUnitId,
  options: { about?: TaskSubject; source?: TaskSource } = {},
): Promise<TaskWithDetails[]> {
  const { about, source } = options;
  const found =
    about === undefined
      ? await listCurrentTasks(
          tx,
          businessUnitId,
          new Date(deps.clock().getTime() - LIST_REACH_MS),
          source,
        )
      : (await listTasksAbout(tx, businessUnitId, about)).filter(
          (task) => source === undefined || task.source === source,
        );
  return withDetails(tx, deps, businessUnitId, inListOrder(found));
}

/** One task of a venue with its details, or `null`: also for a task of another venue. */
export async function findTaskDetails(
  tx: TenantTx,
  deps: Pick<TasksDeps, 'staff'>,
  businessUnitId: BusinessUnitId,
  id: TaskId,
): Promise<TaskWithDetails | null> {
  const task = await findTaskById(tx, businessUnitId, id);
  if (task === null) return null;
  const [detailed] = await withDetails(tx, deps, businessUnitId, [task]);
  return detailed ?? null;
}

/**
 * Who a person doing the work is, as this module needs to know them:
 * the staff member they are, and the departments they work in. The
 * caller says both; this module knows neither users nor roles
 * (ADR 0028, decision 5).
 */
export type TaskWorker = {
  readonly staffMemberId: StaffMemberId;
  readonly departments: readonly Department[];
};

/** The tasks of one person, as their own list shows them. */
export type MyTasks = {
  /** The staff member, or `null` when they do not work at the venue (then there are no tasks). */
  readonly staffMember: { readonly id: StaffMemberId; readonly name: string } | null;
  /** Still to do, the soonest due first, then those they finished today. */
  readonly tasks: readonly TaskWithDetails[];
};

/** Is this task one this person may act on: theirs, or nobody's and of one of their departments? */
export function isWithinReach(task: Task, worker: TaskWorker): boolean {
  if (task.assigneeStaffMemberId === worker.staffMemberId) return true;
  return task.assigneeStaffMemberId === null && worker.departments.includes(task.department);
}

/**
 * A person's own tasks (docs/modules/tasks.md, "A person's own
 * tasks"): those given to them that are still to do, those of their
 * departments that are still to do and that nobody has, and those they
 * finished today by the venue's own date. Stores nothing; `null` when
 * the unit is not in the caller's tenant.
 */
export async function readMyTasks(
  tx: TenantTx,
  deps: Pick<TasksDeps, 'clock' | 'businessUnits' | 'staff'>,
  businessUnitId: BusinessUnitId,
  worker: TaskWorker,
): Promise<MyTasks | null> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return null;
  const people = await deps.staff.listStaffAtUnit(tx, businessUnitId);
  const person = people.find((entry) => entry.id === worker.staffMemberId);
  if (person === undefined) return { staffMember: null, tasks: [] };

  const now = deps.clock();
  const today = localCalendarDateOf(now, unit.timeZone).getTime();
  const current = await listCurrentTasks(
    tx,
    businessUnitId,
    new Date(now.getTime() - LIST_REACH_MS),
  );
  const toDo = current.filter((task) => isOpenTask(task) && isWithinReach(task, worker));
  const finishedToday = current.filter(
    (task) =>
      task.status === 'done' &&
      task.assigneeStaffMemberId === worker.staffMemberId &&
      task.completedAt !== null &&
      localCalendarDateOf(task.completedAt, unit.timeZone).getTime() === today,
  );
  return {
    staffMember: { id: person.id, name: person.name },
    tasks: await withDetails(tx, deps, businessUnitId, [
      ...inListOrder(toDo),
      ...inListOrder(finishedToday),
    ]),
  };
}
