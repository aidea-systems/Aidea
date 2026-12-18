import { appSchema, tenants } from '@bi/db';
import { text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { businessUnitIdColumn, taskIdColumn } from '../branded-ids.js';

/**
 * `app.task_links` — what a task is about, when another module owns
 * that thing (ADR 0028, decision 2). See migration 0000 for the
 * constraints and docs/modules/tasks.md, "What a task is about".
 *
 * `ref_id` is a plain `uuid`: it names a row of a module this one does
 * not depend on, so it has no brand here and no foreign key. The key
 * of a link is its task, module and kind (`task_links_pkey`, declared
 * in the migration).
 */
export const taskLinks = appSchema.table('task_links', {
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  taskId: taskIdColumn('task_id').notNull(),
  moduleKey: text('module_key').notNull(),
  kind: text('kind').notNull(),
  refId: uuid('ref_id').notNull(),
  label: text('label'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
