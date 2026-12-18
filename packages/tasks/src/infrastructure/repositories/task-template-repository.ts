import type { BusinessUnitId, TaskTemplateId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { Department } from '@bi/org-api';
import { and, asc, eq, sql } from 'drizzle-orm';
import { type TaskTemplate, rowToTaskTemplate } from '../../domain/task-template.js';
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

export function isTaskTemplateTitleUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'task_templates_unit_title_unique';
}
