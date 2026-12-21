import type { BusinessUnitId, TaskTemplateId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { Department } from '@bi/org-api';
import { and, asc, eq, sql } from 'drizzle-orm';
import {
  type TaskTemplate,
  type UpdatableTaskTemplateFields,
  rowToTaskTemplate,
} from '../../domain/task-template.js';
import type { TaskPriority } from '../../domain/task.js';
import { taskTemplates } from '../db/tables/task-templates.js';

export async function insertTaskTemplate(
  tx: TenantTx,
  data: {
    tenantId: string;
    businessUnitId: BusinessUnitId;
    title: string;
    department: Department;
    priority: TaskPriority;
    dueInMinutes: number;
    sortOrder: number;
  },
): Promise<TaskTemplate> {
  const inserted = await tx.insert(taskTemplates).values(data).returning();
  const row = inserted[0];
  if (!row) throw new Error('insertTaskTemplate: returning() yielded no row');
  return rowToTaskTemplate(row);
}

/**
 * A template of a business unit by its id, active or not, or `null`:
 * also for a template of another venue.
 */
export async function findTaskTemplateById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: TaskTemplateId,
): Promise<TaskTemplate | null> {
  const rows = await tx
    .select()
    .from(taskTemplates)
    .where(and(eq(taskTemplates.id, id), eq(taskTemplates.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToTaskTemplate(row) : null;
}

/**
 * The same, with the row locked until the transaction ends: two changes
 * to one template happen in turn.
 */
export async function lockTaskTemplateById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: TaskTemplateId,
): Promise<TaskTemplate | null> {
  const rows = await tx
    .select()
    .from(taskTemplates)
    .where(and(eq(taskTemplates.id, id), eq(taskTemplates.businessUnitId, businessUnitId)))
    .limit(1)
    .for('update');
  const row = rows[0];
  return row ? rowToTaskTemplate(row) : null;
}

/**
 * The order a template gets when none is given: after the venue's last,
 * counting deactivated ones; 0 for the first.
 */
export async function nextTaskTemplateSortOrder(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<number> {
  const rows = await tx
    .select({ last: sql<number | null>`max(${taskTemplates.sortOrder})` })
    .from(taskTemplates)
    .where(eq(taskTemplates.businessUnitId, businessUnitId));
  const last = rows[0]?.last ?? null;
  return last === null ? 0 : Number(last) + 1;
}

/** Partial update over the mutable fields (ADR 0013). Empty input issues no UPDATE. */
export async function updateTaskTemplateFields(
  tx: TenantTx,
  id: TaskTemplateId,
  fields: Partial<UpdatableTaskTemplateFields>,
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (fields.title !== undefined) set.title = fields.title;
  if (fields.department !== undefined) set.department = fields.department;
  if (fields.priority !== undefined) set.priority = fields.priority;
  if (fields.dueInMinutes !== undefined) set.dueInMinutes = fields.dueInMinutes;
  if (fields.sortOrder !== undefined) set.sortOrder = fields.sortOrder;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;

  await tx.update(taskTemplates).set(set).where(eq(taskTemplates.id, id));
}

/**
 * Move the lifecycle state and replace `metadata` in one UPDATE.
 * `isActive: null` leaves the state alone and only records `metadata`
 * (a repeated call that carried a reason).
 */
export async function writeTaskTemplateLifecycle(
  tx: TenantTx,
  id: TaskTemplateId,
  isActive: boolean | null,
  metadata: Record<string, unknown>,
): Promise<void> {
  const set: Record<string, unknown> = { metadata, updatedAt: sql`now()` };
  if (isActive !== null) {
    set.isActive = isActive;
    set.deactivatedAt = isActive ? null : sql`now()`;
  }
  await tx.update(taskTemplates).set(set).where(eq(taskTemplates.id, id));
}

/** A venue's active templates, in the order they are offered: `sort_order`, then title. */
export async function listActiveTaskTemplates(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<TaskTemplate[]> {
  const rows = await tx
    .select()
    .from(taskTemplates)
    .where(and(eq(taskTemplates.businessUnitId, businessUnitId), eq(taskTemplates.isActive, true)))
    .orderBy(asc(taskTemplates.sortOrder), asc(sql`lower(${taskTemplates.title})`));
  return rows.map(rowToTaskTemplate);
}

/** Every template of a venue, deactivated ones included, in the same order. */
export async function listAllTaskTemplates(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<TaskTemplate[]> {
  const rows = await tx
    .select()
    .from(taskTemplates)
    .where(eq(taskTemplates.businessUnitId, businessUnitId))
    .orderBy(asc(taskTemplates.sortOrder), asc(sql`lower(${taskTemplates.title})`));
  return rows.map(rowToTaskTemplate);
}

export function isTaskTemplateTitleUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'task_templates_unit_title_unique';
}
