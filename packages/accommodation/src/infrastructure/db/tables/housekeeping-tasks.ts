import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  businessUnitIdColumn,
  housekeepingTaskIdColumn,
  roomIdColumn,
  roomReservationIdColumn,
  staffMemberIdColumn,
} from '../branded-ids.js';

/**
 * What kind of clean a task is. Paired with the DB CHECK
 * `housekeeping_tasks_kind_check` in migration 0005 (ADR 0012): change
 * both, in a new migration. `checkout` is the full clean of an empty
 * room, and the only kind so far.
 */
export const HOUSEKEEPING_TASK_KINDS = ['checkout'] as const;

/**
 * How far a clean is. Paired with the DB CHECK
 * `housekeeping_tasks_status_check` in migration 0005. The strings are
 * the frontend's.
 */
export const HOUSEKEEPING_TASK_STATUSES = ['pending', 'in-progress', 'done', 'inspected'] as const;

/**
 * `app.housekeeping_tasks` — one clean of one room. See migration 0005
 * for the constraints and docs/modules/accommodation.md,
 * "HousekeepingTask", for the prose model.
 *
 * `kind` and `status` are plain `text`; the row mapper lifts them.
 */
export const housekeepingTasks = appSchema.table('housekeeping_tasks', {
  id: housekeepingTaskIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  roomId: roomIdColumn('room_id').notNull(),
  kind: text('kind').notNull(),
  status: text('status').notNull().default('pending'),
  reservationId: roomReservationIdColumn('reservation_id'),
  assigneeStaffMemberId: staffMemberIdColumn('assignee_staff_member_id'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  completedBy: uuid('completed_by'),
  issue: text('issue'),
  inspectedAt: timestamp('inspected_at', { withTimezone: true }),
  inspectedBy: uuid('inspected_by'),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
