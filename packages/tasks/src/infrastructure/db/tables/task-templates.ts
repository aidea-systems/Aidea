import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { boolean, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { businessUnitIdColumn, taskTemplateIdColumn } from '../branded-ids.js';

/**
 * `app.task_templates` — a kind of request a venue gets often. See
 * migration 0000 for the constraints and docs/modules/tasks.md,
 * "TaskTemplate", for the prose model.
 *
 * `department` and `priority` are plain `text`; the row mapper lifts
 * them. The foreign key to `org`'s business units is declared in the
 * migration only: this module does not import its table definitions.
 */
export const taskTemplates = appSchema.table('task_templates', {
  id: taskTemplateIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  title: text('title').notNull(),
  department: text('department').notNull(),
  priority: text('priority').notNull(),
  dueInMinutes: integer('due_in_minutes').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
