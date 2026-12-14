import type {
  BusinessUnitId,
  HousekeepingTaskId,
  RoomId,
  RoomReservationId,
  StaffMemberId,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import { and, asc, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import {
  type HousekeepingTask,
  type HousekeepingTaskKind,
  rowToHousekeepingTask,
} from '../../domain/housekeeping-task.js';
import { housekeepingTasks } from '../db/tables/housekeeping-tasks.js';

const OPEN = ['pending', 'in-progress'] as const;

/** A task of a business unit by its id, or `null`: also for a task of another venue. */
export async function findHousekeepingTaskById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: HousekeepingTaskId,
): Promise<HousekeepingTask | null> {
  const rows = await tx
    .select()
    .from(housekeepingTasks)
    .where(and(eq(housekeepingTasks.id, id), eq(housekeepingTasks.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToHousekeepingTask(row) : null;
}

/**
 * The same, with the row locked until the transaction ends: two changes
 * to one task happen in turn.
 */
export async function lockHousekeepingTaskById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: HousekeepingTaskId,
): Promise<HousekeepingTask | null> {
  const rows = await tx
    .select()
    .from(housekeepingTasks)
    .where(and(eq(housekeepingTasks.id, id), eq(housekeepingTasks.businessUnitId, businessUnitId)))
    .limit(1)
    .for('update');
  const row = rows[0];
  return row ? rowToHousekeepingTask(row) : null;
}

/**
 * The task of a room that is still to do, or `null`. A room has one at
 * most (`housekeeping_tasks_one_open_per_room`). The row is locked, so
 * that the caller's change to it and the task's own steps do not cross.
 */
export async function lockOpenTaskOfRoom(
  tx: TenantTx,
  roomId: RoomId,
): Promise<HousekeepingTask | null> {
  const rows = await tx
    .select()
    .from(housekeepingTasks)
    .where(and(eq(housekeepingTasks.roomId, roomId), inArray(housekeepingTasks.status, [...OPEN])))
    .limit(1)
    .for('update');
  const row = rows[0];
  return row ? rowToHousekeepingTask(row) : null;
}

/** The task of a room that was written last, whatever its status, or `null`. The row is locked. */
export async function lockNewestTaskOfRoom(
  tx: TenantTx,
  roomId: RoomId,
): Promise<HousekeepingTask | null> {
  const rows = await tx
    .select()
    .from(housekeepingTasks)
    .where(eq(housekeepingTasks.roomId, roomId))
    .orderBy(desc(housekeepingTasks.createdAt), desc(housekeepingTasks.id))
    .limit(1)
    .for('update');
  const row = rows[0];
  return row ? rowToHousekeepingTask(row) : null;
}

/**
 * Write a task for a room. **The caller holds the venue's booking
 * lock** and has seen that the room has no task still to do; the
 * unique index refuses a second one.
 */
export async function insertHousekeepingTask(
  tx: TenantTx,
  data: {
    tenantId: string;
    businessUnitId: BusinessUnitId;
    roomId: RoomId;
    kind: HousekeepingTaskKind;
    reservationId: RoomReservationId | null;
    createdBy: string;
  },
): Promise<HousekeepingTask> {
  const inserted = await tx.insert(housekeepingTasks).values(data).returning();
  const row = inserted[0];
  if (!row) throw new Error('insertHousekeepingTask: returning() yielded no row');
  return rowToHousekeepingTask(row);
}

/** What a step of a task may change. Everything else of a task is fixed (the grants say so too). */
export type HousekeepingTaskProgress = Partial<{
  status: HousekeepingTask['status'];
  assigneeStaffMemberId: StaffMemberId | null;
  startedAt: Date | null;
  completedAt: Date;
  completedBy: string;
  issue: string | null;
  inspectedAt: Date;
  inspectedBy: string;
}>;

/** Move a task on. **The caller holds the task's row.** */
export async function writeHousekeepingTaskProgress(
  tx: TenantTx,
  id: HousekeepingTaskId,
  progress: HousekeepingTaskProgress,
): Promise<HousekeepingTask> {
  const updated = await tx
    .update(housekeepingTasks)
    .set({ ...progress, updatedAt: sql`now()` })
    .where(eq(housekeepingTasks.id, id))
    .returning();
  const row = updated[0];
  if (!row) throw new Error(`writeHousekeepingTaskProgress: task ${id} is not there`);
  return rowToHousekeepingTask(row);
}

/**
 * The tasks a venue's board is chosen from, oldest first: every task
 * still to do, and those finished or inspected since `since`. Which of
 * the finished ones belong on the board of a given day is decided by
 * `tasksOnBoard`, with the venue's own calendar.
 */
export async function listBoardCandidates(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  since: Date,
): Promise<HousekeepingTask[]> {
  const rows = await tx
    .select()
    .from(housekeepingTasks)
    .where(
      and(
        eq(housekeepingTasks.businessUnitId, businessUnitId),
        or(
          inArray(housekeepingTasks.status, [...OPEN]),
          gte(housekeepingTasks.completedAt, since),
          gte(housekeepingTasks.inspectedAt, since),
        ),
      ),
    )
    .orderBy(asc(housekeepingTasks.createdAt), asc(housekeepingTasks.id));
  return rows.map(rowToHousekeepingTask);
}
