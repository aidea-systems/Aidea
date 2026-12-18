-- Tasks, migration 0000: request types, tasks, and what a task is about.
--
-- Rules: docs/modules/tasks.md; docs/adr/0028-tasks-and-what-a-task-is-about.md.
--
-- A task is a piece of work for a department of a venue, from asked to
-- done. A template is a kind of request the venue gets often. A link
-- says what a task is about when another module owns that thing.
--
-- Foreign keys point to app.business_units and app.staff_members (org),
-- the one module `tasks` declares as a dependency. Nothing here points
-- at a room, a stay or a table: see app.task_links below.
--
-- All three tables are tenant-scoped (ADR 0010) with the standard
-- policy in the `nullif` form.

-- ============================================================================
-- 1. app.task_templates
-- ============================================================================

create table app.task_templates (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Plain single-column FK: guarantees the unit exists, not that it is
  -- in the same tenant (FK checks do not go through RLS). The services
  -- load the business unit under RLS before writing, which is what
  -- enforces same-tenant.
  business_unit_id uuid not null
    constraint task_templates_business_unit_fk
    references app.business_units(id),

  -- Stored trimmed. The length is paired with TASK_TITLE_MAX_LENGTH in
  --   packages/tasks/src/domain/task.ts
  title text not null
    constraint task_templates_title_check
    check (title = btrim(title) and char_length(title) between 1 and 80),

  -- Paired with DEPARTMENTS in
  --   packages/org-api/src/department.ts
  -- Adding a department (per ADR 0012) means updating that constant and
  -- a new migration that drops and recreates this CHECK and the one on
  -- app.tasks.
  department text not null
    constraint task_templates_department_check
    check (department in (
      'management', 'front-office', 'housekeeping', 'maintenance', 'sales',
      'finance', 'security', 'service', 'kitchen', 'bar'
    )),

  -- Paired with TASK_PRIORITIES in packages/tasks/src/domain/task.ts:
  -- change both, and the CHECK on app.tasks, in a new migration.
  priority text not null
    constraint task_templates_priority_check
    check (priority in ('low', 'normal', 'high')),

  -- How long after it is asked a task made from this is due. Up to a
  -- week; paired with TASK_DUE_IN_MINUTES_MAX in the same file.
  due_in_minutes integer not null
    constraint task_templates_due_in_minutes_check
    check (due_in_minutes between 1 and 10080),

  sort_order integer not null default 0
    constraint task_templates_sort_order_check
    check (sort_order >= 0),

  metadata jsonb not null default '{}'::jsonb,

  is_active boolean not null default true,
  deactivated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint task_templates_deactivation_consistency_check
    check (
      (is_active and deactivated_at is null)
      or (not is_active and deactivated_at is not null)
    )
);

-- A title is used once in a business unit, ignoring letter case and
-- counting deactivated templates.
create unique index task_templates_unit_title_unique
  on app.task_templates (tenant_id, business_unit_id, lower(title));

-- So that a task's template is a template of the task's own venue, by
-- a composite foreign key.
create unique index task_templates_id_business_unit_unique
  on app.task_templates (id, business_unit_id);

alter table app.task_templates enable row level security;

create policy tenant_isolation on app.task_templates
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.task_templates to app_user, app_service;
-- No DELETE per ADR 0009.

-- ============================================================================
-- 2. app.tasks
-- ============================================================================
--
-- No is_active: a task has a status instead (a carve-out from ADR 0009,
-- like app.periods and app.housekeeping_tasks). A task that should not
-- exist is cancelled, never deleted.

create table app.tasks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- See the note on app.task_templates.business_unit_id.
  business_unit_id uuid not null
    constraint tasks_business_unit_fk
    references app.business_units(id),

  -- Copied from the template when there is one, so that changing a
  -- template later changes no task. Lengths are paired with
  -- TASK_TITLE_MAX_LENGTH and TASK_DETAIL_MAX_LENGTH in
  --   packages/tasks/src/domain/task.ts
  title text not null
    constraint tasks_title_check
    check (title = btrim(title) and char_length(title) between 1 and 80),
  detail text
    constraint tasks_detail_check
    check (detail is null or (detail = btrim(detail) and char_length(detail) between 1 and 200)),

  -- Paired with DEPARTMENTS in packages/org-api/src/department.ts; see
  -- the note on app.task_templates.department.
  department text not null
    constraint tasks_department_check
    check (department in (
      'management', 'front-office', 'housekeeping', 'maintenance', 'sales',
      'finance', 'security', 'service', 'kitchen', 'bar'
    )),

  -- Paired with TASK_PRIORITIES in packages/tasks/src/domain/task.ts.
  priority text not null
    constraint tasks_priority_check
    check (priority in ('low', 'normal', 'high')),

  -- Where the task comes from. Paired with TASK_SOURCES in the same
  -- file: change both in a new migration. The frontend's other sources
  -- (checklist, incident, handover, maintenance) join with their
  -- features.
  source text not null
    constraint tasks_source_check
    check (source in ('manual', 'guest-request')),

  -- The template it was made from, if any: one of the same venue.
  template_id uuid,

  -- Paired with TASK_STATUSES in the same file. 'open', 'in-progress'
  -- and 'done' are the frontend's strings.
  status text not null default 'open'
    constraint tasks_status_check
    check (status in ('open', 'in-progress', 'done', 'cancelled')),

  due_at timestamptz not null,

  -- The staff member who has it. A name on the list: a staff member is
  -- not a sign-in account. That the person works at this venue is
  -- checked when the task is given; the foreign key does not go
  -- through RLS, so that check is also what keeps it in the tenant.
  assignee_staff_member_id uuid
    constraint tasks_assignee_fk
    references app.staff_members(id),

  started_at timestamptz,

  -- When it was finished and which signed-in user said so.
  completed_at timestamptz,
  completed_by uuid,

  cancelled_at timestamptz,
  cancelled_by uuid,
  -- The length is paired with TASK_CANCELLATION_REASON_MAX_LENGTH.
  cancellation_reason text
    constraint tasks_cancellation_reason_check
    check (
      cancellation_reason is null
      or (cancellation_reason = btrim(cancellation_reason)
          and char_length(cancellation_reason) between 1 and 200)
    ),

  -- Makes adding a task safe to repeat.
  client_request_id uuid not null,

  -- Hosts status_history: one entry per change of status.
  metadata jsonb not null default '{}'::jsonb,

  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Finished exactly when it says so, by someone.
  constraint tasks_completed_consistency_check
    check (
      (completed_at is not null) = (status = 'done')
      and (completed_by is not null) = (completed_at is not null)
    ),
  -- Cancelled exactly when it says so, by someone, for a reason.
  constraint tasks_cancelled_consistency_check
    check (
      (cancelled_at is not null) = (status = 'cancelled')
      and (cancelled_by is not null) = (cancelled_at is not null)
      and (cancellation_reason is not null) = (cancelled_at is not null)
    ),
  -- A task in progress was started; an open one was not (opening a task
  -- again clears it).
  constraint tasks_started_consistency_check
    check (
      (status <> 'in-progress' or started_at is not null)
      and (status <> 'open' or started_at is null)
    ),

  constraint tasks_template_in_business_unit_fk
    foreign key (template_id, business_unit_id)
    references app.task_templates(id, business_unit_id)
);

-- A request repeated by a client that did not see the answer makes no
-- second task.
create unique index tasks_client_request_unique
  on app.tasks (tenant_id, business_unit_id, client_request_id);

-- So that a link's task is a task of the link's own venue.
create unique index tasks_id_business_unit_unique
  on app.tasks (id, business_unit_id);

-- A venue's list: what is still to do, the soonest due first.
create index tasks_tenant_unit_status_due_idx
  on app.tasks (tenant_id, business_unit_id, status, due_at);

-- A cancelled task does not change again, for anyone. The grants below
-- already limit the application roles to a task's progress; this holds
-- the other half, that cancelling is final.
--
-- SECURITY INVOKER with a pinned search_path, the form of
-- app.check_transaction_balance (financial migration 0015).
create function app.refuse_change_to_cancelled_task()
returns trigger
language plpgsql
security invoker
set search_path = app, pg_catalog
as $$
begin
  if old.status = 'cancelled' then
    raise exception 'Task % was cancelled and cannot be changed', old.id
      using errcode = '23000', constraint = 'tasks_cancelled_immutable';
  end if;
  return new;
end;
$$;

create trigger tasks_cancelled_immutable
  before update on app.tasks
  for each row
  execute function app.refuse_change_to_cancelled_task();

alter table app.tasks enable row level security;

create policy tenant_isolation on app.tasks
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- A task is written and read, and of a task only its progress changes:
-- what it is, for which department, by when and who asked are fixed.
-- No delete (ADR 0009).
grant select, insert on app.tasks to app_user, app_service;
grant update (
  status,
  assignee_staff_member_id,
  started_at,
  completed_at,
  completed_by,
  cancelled_at,
  cancelled_by,
  cancellation_reason,
  metadata,
  updated_at
) on app.tasks to app_user, app_service;

-- ============================================================================
-- 3. app.task_links
-- ============================================================================
--
-- What a task is about, when another module owns that thing: a room, a
-- stay (ADR 0028, decision 2). Named by the owning module's key, a kind
-- and the thing's id, **with no foreign key**: `tasks` does not depend
-- on the modules it links to. This is how a ledger entry names a
-- module's document (financial migration 0019).
--
-- That the thing exists and may be linked is checked by whoever makes
-- the link, at the composition root. The database checks the shape.
--
-- A link is part of its task and is never addressed by itself, so it
-- has no id of its own: its key is the task and the kind (a documented
-- exception to the id column every entity has). It has no lifecycle
-- either: written with its task, never changed.

create table app.task_links (
  tenant_id uuid not null references app.tenants(id),
  business_unit_id uuid not null,
  task_id uuid not null,

  -- The owning module's key from the module registry. Open text: the
  -- database checks the shape only. The pattern is paired with
  -- MODULE_KEY_PATTERN in
  --   packages/core/src/runtime/module-registry.ts
  module_key text not null
    constraint task_links_module_key_format_check
    check (module_key ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),

  -- What kind of thing: 'room', 'reservation'. Open text too; which
  -- kinds exist is decided by the composition root. The pattern and the
  -- length are paired with TASK_LINK_KIND_PATTERN in
  --   packages/tasks/src/domain/task-link.ts
  kind text not null
    constraint task_links_kind_format_check
    check (kind ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' and char_length(kind) <= 40),

  ref_id uuid not null,

  -- What to show for it: a room's number, a reservation's number. A
  -- fact of the thing, never a sentence. The length is paired with
  -- TASK_LINK_LABEL_MAX_LENGTH in the same file.
  label text
    constraint task_links_label_check
    check (label is null or (label = btrim(label) and char_length(label) between 1 and 60)),

  created_at timestamptz not null default now(),

  -- At most one link of a kind per task.
  constraint task_links_pkey primary key (task_id, module_key, kind),

  constraint task_links_task_in_business_unit_fk
    foreign key (task_id, business_unit_id)
    references app.tasks(id, business_unit_id)
);

-- "Every task about this room", "this stay's requests".
create index task_links_tenant_unit_subject_idx
  on app.task_links (tenant_id, business_unit_id, module_key, kind, ref_id);

alter table app.task_links enable row level security;

create policy tenant_isolation on app.task_links
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- Written with its task and never changed. No update, no delete.
grant select, insert on app.task_links to app_user, app_service;
