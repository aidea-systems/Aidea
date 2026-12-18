import type { BusinessUnitId, StaffMemberId, TaskId, TaskTemplateId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { Department } from '@bi/org-api';
import { and, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { type TaskLink, type TaskSubject, rowToTaskLink } from '../../domain/task-link.js';
import {
  type Task,
  type TaskPriority,
  type TaskSource,
  type TaskStatus,
  rowToTask,
} from '../../domain/task.js';
import { taskLinks } from '../db/tables/task-links.js';
import { tasks } from '../db/tables/tasks.js';

const OPEN = ['open', 'in-progress'] as const;

/**
 * Write a task and what it is about. The links are part of the task:
 * they are written here, once, and never again.
 */
export async function insertTask(
  tx: TenantTx,
  data: {
    tenantId: string;
    businessUnitId: BusinessUnitId;
    title: string;
    detail: string | null;
    department: Department;
    priority: TaskPriority;
    source: TaskSource;
    templateId: TaskTemplateId | null;
    dueAt: Date;
    assigneeStaffMemberId: StaffMemberId | null;
    clientRequestId: string;
    metadata: Record<string, unknown>;
    createdBy: string;
  },
  links: readonly TaskLink[],
): Promise<Task> {
  const inserted = await tx.insert(tasks).values(data).returning();
  const row = inserted[0];
  if (!row) throw new Error('insertTask: returning() yielded no row');
  if (links.length > 0) {
    await tx.insert(taskLinks).values(
      links.map((link) => ({
        tenantId: data.tenantId,
        businessUnitId: data.businessUnitId,
        taskId: row.id,
        moduleKey: link.moduleKey,
        kind: link.kind,
        refId: link.refId,
        label: link.label,
      })),
    );
  }
  return rowToTask(row);
}

/** A task of a business unit by its id, or `null`: also for a task of another venue. */
export async function findTaskById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: TaskId,
): Promise<Task | null> {
  const rows = await tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, id), eq(tasks.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToTask(row) : null;
}

/**
 * The same, with the row locked until the transaction ends: two steps
 * on one task happen in turn.
 */
export async function lockTaskById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: TaskId,
): Promise<Task | null> {
  const rows = await tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, id), eq(tasks.businessUnitId, businessUnitId)))
    .limit(1)
    .for('update');
  const row = rows[0];
  return row ? rowToTask(row) : null;
}

/** The task a client request made in this business unit, or `null`. */
export async function findTaskByClientRequestId(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  clientRequestId: string,
): Promise<Task | null> {
  const rows = await tx
    .select()
    .from(tasks)
    .where(
      and(eq(tasks.businessUnitId, businessUnitId), eq(tasks.clientRequestId, clientRequestId)),
    )
    .limit(1);
  const row = rows[0];
  return row ? rowToTask(row) : null;
}

export function isTaskClientRequestUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'tasks_client_request_unique';
}

/** What a step of a task may change. Everything else of a task is fixed (the grants say so too). */
export type TaskProgress = Partial<{
  status: TaskStatus;
  assigneeStaffMemberId: StaffMemberId | null;
  startedAt: Date | null;
  completedAt: Date | null;
  completedBy: string | null;
  cancelledAt: Date;
  cancelledBy: string;
  cancellationReason: string;
  metadata: Record<string, unknown>;
}>;

/** Move a task on. **The caller holds the task's row.** */
export async function writeTaskProgress(
  tx: TenantTx,
  id: TaskId,
  progress: TaskProgress,
): Promise<Task> {
  const updated = await tx
    .update(tasks)
    .set({ ...progress, updatedAt: sql`now()` })
    .where(eq(tasks.id, id))
    .returning();
  const row = updated[0];
  if (!row) throw new Error(`writeTaskProgress: task ${id} is not there`);
  return rowToTask(row);
}

/**
 * A venue's tasks that are still to do, and those finished or cancelled
 * since `since`; with `source`, only those that come from there. In no
 * particular order: the service puts them in the order a list shows.
 */
export async function listCurrentTasks(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  since: Date,
  source?: TaskSource,
): Promise<Task[]> {
  const rows = await tx
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.businessUnitId, businessUnitId),
        source === undefined ? undefined : eq(tasks.source, source),
        or(
          inArray(tasks.status, [...OPEN]),
          gte(tasks.completedAt, since),
          gte(tasks.cancelledAt, since),
        ),
      ),
    );
  return rows.map(rowToTask);
}

/** Every task of a venue that is about one thing, whatever its age. In no particular order. */
export async function listTasksAbout(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  subject: TaskSubject,
): Promise<Task[]> {
  const rows = await tx
    .select({ task: tasks })
    .from(tasks)
    .innerJoin(taskLinks, eq(taskLinks.taskId, tasks.id))
    .where(
      and(
        eq(tasks.businessUnitId, businessUnitId),
        eq(taskLinks.businessUnitId, businessUnitId),
        eq(taskLinks.moduleKey, subject.moduleKey),
        eq(taskLinks.kind, subject.kind),
        eq(taskLinks.refId, subject.refId),
      ),
    );
  return rows.map((row) => rowToTask(row.task));
}

/** What each of these tasks is about, by task. A task with no link is absent. */
export async function listLinksOfTasks(
  tx: TenantTx,
  taskIds: readonly TaskId[],
): Promise<Map<TaskId, TaskLink[]>> {
  const byTask = new Map<TaskId, TaskLink[]>();
  if (taskIds.length === 0) return byTask;
  const rows = await tx
    .select()
    .from(taskLinks)
    .where(inArray(taskLinks.taskId, [...taskIds]))
    .orderBy(taskLinks.moduleKey, taskLinks.kind);
  for (const row of rows) {
    const links = byTask.get(row.taskId) ?? [];
    links.push(rowToTaskLink(row));
    byTask.set(row.taskId, links);
  }
  return byTask;
}
