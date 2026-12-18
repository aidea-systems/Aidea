-- Tasks, migration 0001: a fourth priority, and faults as a source.
--
-- Rules: docs/modules/tasks.md, "A fault";
-- docs/adr/0028-tasks-and-what-a-task-is-about.md, "Faults".
--
-- A fault (a broken lamp, a tap) is a task for the maintenance
-- department. Two closed lists grow for it. Each CHECK is dropped and
-- recreated with the longer list, as ADR 0012 asks of a list that is
-- paired with a TypeScript constant.

-- ============================================================================
-- 1. Priority: 'urgent'
-- ============================================================================
--
-- Paired with TASK_PRIORITIES in
--   packages/tasks/src/infrastructure/db/tables/tasks.ts
-- 'low', 'normal' and 'high' are the frontend's for a task; 'urgent' is
-- its fourth for a work order, and any task may have it.

alter table app.task_templates
  drop constraint task_templates_priority_check;
alter table app.task_templates
  add constraint task_templates_priority_check
  check (priority in ('low', 'normal', 'high', 'urgent'));

alter table app.tasks
  drop constraint tasks_priority_check;
alter table app.tasks
  add constraint tasks_priority_check
  check (priority in ('low', 'normal', 'high', 'urgent'));

-- ============================================================================
-- 2. Source: 'maintenance'
-- ============================================================================
--
-- Paired with TASK_SOURCES in the same file. A task whose source is
-- 'maintenance' is a fault someone reported. The frontend's remaining
-- sources (checklist, incident, handover) join with their features.

alter table app.tasks
  drop constraint tasks_source_check;
alter table app.tasks
  add constraint tasks_source_check
  check (source in ('manual', 'guest-request', 'maintenance'));

-- "A venue's faults": the Maintenance screen's list.
create index tasks_tenant_unit_source_status_idx
  on app.tasks (tenant_id, business_unit_id, source, status);
