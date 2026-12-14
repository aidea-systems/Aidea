import type {
  BusinessUnitId,
  HousekeepingTaskId,
  RoomId,
  RoomReservationId,
  StaffMemberId,
} from '@bi/core';
import {
  HOUSEKEEPING_TASK_KINDS,
  HOUSEKEEPING_TASK_STATUSES,
  type housekeepingTasks,
} from '../infrastructure/db/tables/housekeeping-tasks.js';

export { HOUSEKEEPING_TASK_KINDS, HOUSEKEEPING_TASK_STATUSES };
export type HousekeepingTaskKind = (typeof HOUSEKEEPING_TASK_KINDS)[number];
export type HousekeepingTaskStatus = (typeof HOUSEKEEPING_TASK_STATUSES)[number];

/**
 * Longest note on what a clean found. Paired with the DB CHECK
 * `housekeeping_tasks_issue_check` in migration 0005.
 */
export const HOUSEKEEPING_ISSUE_MAX_LENGTH = 500;

/**
 * Domain shape of a HousekeepingTask row: one clean of one room
 * (docs/modules/accommodation.md, "HousekeepingTask").
 *
 * A room is `dirty` exactly when it has a task that is still to do
 * (`isOpenTask`). `completedBy` and `inspectedBy` are signed-in users'
 * ids: the assignee is a staff member and a name on the board, not the
 * one who is recorded as having said the room is done.
 */
export type HousekeepingTask = {
  readonly id: HousekeepingTaskId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly roomId: RoomId;
  readonly kind: HousekeepingTaskKind;
  readonly status: HousekeepingTaskStatus;
  /** The stay whose guest left the room, when that is what dirtied it. */
  readonly reservationId: RoomReservationId | null;
  readonly assigneeStaffMemberId: StaffMemberId | null;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly completedBy: string | null;
  /** Something the clean found, in words. */
  readonly issue: string | null;
  readonly inspectedAt: Date | null;
  readonly inspectedBy: string | null;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** Still to do: the room it is for is dirty. */
export const isOpenTask = (task: Pick<HousekeepingTask, 'status'>): boolean =>
  task.status === 'pending' || task.status === 'in-progress';

export function rowToHousekeepingTask(
  row: typeof housekeepingTasks.$inferSelect,
): HousekeepingTask {
  const kind = HOUSEKEEPING_TASK_KINDS.find((k) => k === row.kind);
  const status = HOUSEKEEPING_TASK_STATUSES.find((s) => s === row.status);
  if (kind === undefined || status === undefined) {
    // The table's CHECKs say otherwise.
    throw new Error(
      `housekeeping task ${row.id}: a column holds a value its CHECK should have refused`,
    );
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    roomId: row.roomId,
    kind,
    status,
    reservationId: row.reservationId,
    assigneeStaffMemberId: row.assigneeStaffMemberId,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    completedBy: row.completedBy,
    issue: row.issue,
    inspectedAt: row.inspectedAt,
    inspectedBy: row.inspectedBy,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Which of a venue's tasks its housekeeping board shows for a calendar
 * date of the venue (docs/modules/accommodation.md, "HousekeepingTask",
 * "The board"). Pure.
 *
 *   - every task still to do, whatever day it is from;
 *   - the tasks finished today;
 *   - a task finished earlier that still waits for its inspection,
 *     while its room is as that clean left it: clean and empty, and no
 *     later task of the room among those given;
 *   - the tasks inspected today.
 *
 * `dateOf` gives the venue's calendar date of a moment, and `isClean`
 * says whether a room shows as `clean` now: cleaned, in service and
 * with nobody in it. The order given is kept.
 */
export function tasksOnBoard(
  tasks: readonly HousekeepingTask[],
  today: Date,
  dateOf: (moment: Date) => Date,
  isClean: (roomId: RoomId) => boolean,
): HousekeepingTask[] {
  const isToday = (moment: Date | null) =>
    moment !== null && dateOf(moment).getTime() === today.getTime();
  const newestOfRoom = new Map<RoomId, HousekeepingTask>();
  for (const task of tasks) {
    const newest = newestOfRoom.get(task.roomId);
    if (newest === undefined || task.createdAt.getTime() > newest.createdAt.getTime()) {
      newestOfRoom.set(task.roomId, task);
    }
  }
  return tasks.filter((task) => {
    if (isOpenTask(task)) return true;
    if (task.status === 'inspected') return isToday(task.inspectedAt);
    if (isToday(task.completedAt)) return true;
    return isClean(task.roomId) && newestOfRoom.get(task.roomId)?.id === task.id;
  });
}
