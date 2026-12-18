import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  businessUnitIdColumn,
  staffMemberIdColumn,
  taskIdColumn,
  taskTemplateIdColumn,
} from '../branded-ids.js';

/**
 * How urgent a task is, the least urgent first. Paired with the DB
 * CHECKs `tasks_priority_check` and `task_templates_priority_check`
 * (migration 0000, recreated by 0001; ADR 0012): change all three, in a
 * new migration. The strings are the frontend's: three for a task, and
 * `urgent`, its fourth for a work order, which any task may have.
 */
export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;

/**
 * How far a task is. Paired with the DB CHECK `tasks_status_check` in
 * migration 0000. `open`, `in-progress` and `done` are the frontend's;
 * `cancelled` is ours (ADR 0028, decision 7).
 */
export const TASK_STATUSES = ['open', 'in-progress', 'done', 'cancelled'] as const;

/**
 * Where a task comes from. Paired with the DB CHECK
 * `tasks_source_check` (migration 0000, recreated by 0001).
 * `maintenance` is a fault someone reported (docs/modules/tasks.md, "A
 * fault"). The frontend has more (`checklist`, `incident`, `handover`);
 * each joins this list, and that CHECK, with its feature.
 */
export const TASK_SOURCES = ['manual', 'guest-request', 'maintenance'] as const;

/**
 * `app.tasks` — one piece of work for a department of a venue. See
 * migration 0000 for the constraints and docs/modules/tasks.md, "Task",
 * for the prose model.
 *
 * The closed-list columns are plain `text`; the row mapper lifts them.
 */
export const tasks = appSchema.table('tasks', {
  id: taskIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  title: text('title').notNull(),
  detail: text('detail'),
  department: text('department').notNull(),
  priority: text('priority').notNull(),
  source: text('source').notNull(),
  templateId: taskTemplateIdColumn('template_id'),
  status: text('status').notNull().default('open'),
  dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
  assigneeStaffMemberId: staffMemberIdColumn('assignee_staff_member_id'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  completedBy: uuid('completed_by'),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelledBy: uuid('cancelled_by'),
  cancellationReason: text('cancellation_reason'),
  clientRequestId: uuid('client_request_id').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
