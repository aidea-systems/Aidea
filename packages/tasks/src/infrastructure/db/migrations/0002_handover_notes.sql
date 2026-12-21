-- Tasks, migration 0002: handover notes.
--
-- Rules: docs/modules/tasks.md, "HandoverNote";
-- docs/adr/0028-tasks-and-what-a-task-is-about.md, "Handover notes".
--
-- What a department's shift that is ending tells the one that takes
-- over. Written once, marked as read once, never changed otherwise and
-- never deleted.
--
-- Tenant-scoped (ADR 0010), with the standard policy in the `nullif`
-- form.

-- ============================================================================
-- app.handover_notes
-- ============================================================================
--
-- Two of the columns every entity has are absent, on purpose:
--   - no is_active: a note is never deactivated (a carve-out from ADR
--     0009, like app.source_records: it is a record of what was said);
--   - no updated_at: the one change a note ever sees is being marked as
--     read, and that has its own moment, acknowledged_at.

create table app.handover_notes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Plain single-column FK: guarantees the unit exists, not that it is
  -- in the same tenant (FK checks do not go through RLS). The service
  -- loads the business unit under RLS before writing, which is what
  -- enforces same-tenant.
  business_unit_id uuid not null
    constraint handover_notes_business_unit_fk
    references app.business_units(id),

  -- Whose handover it is, which decides who reads it. Paired with
  -- DEPARTMENTS in
  --   packages/org-api/src/department.ts
  -- Adding a department (per ADR 0012) means updating that constant and
  -- a new migration that drops and recreates this CHECK and the two of
  -- migration 0000 (app.tasks, app.task_templates).
  department text not null
    constraint handover_notes_department_check
    check (department in (
      'management', 'front-office', 'housekeeping', 'maintenance', 'sales',
      'finance', 'security', 'service', 'kitchen', 'bar'
    )),

  -- The shift that is ending, as the screen names it ("Morning"). A
  -- label and not a closed list: each application names its own shifts,
  -- and no rule depends on which it is. Stored trimmed; the length is
  -- paired with HANDOVER_SHIFT_MAX_LENGTH in
  --   packages/tasks/src/domain/handover-note.ts
  shift text not null
    constraint handover_notes_shift_check
    check (shift = btrim(shift) and char_length(shift) between 1 and 40),

  -- What the next shift needs to know. Free text, and personal data
  -- when it names someone: never logged. Stored trimmed; the length is
  -- paired with HANDOVER_TEXT_MAX_LENGTH in the same file.
  body text not null
    constraint handover_notes_body_check
    check (body = btrim(body) and char_length(body) between 1 and 800),

  -- By the server's clock, and the signed-in user who wrote it. No FK:
  -- a user lives in Supabase Auth, and the seed writes as the system
  -- actor.
  written_at timestamptz not null,
  written_by uuid not null,

  -- When it was marked as read, and by which signed-in user. Once.
  acknowledged_at timestamptz,
  acknowledged_by uuid,

  -- Makes writing a note safe to repeat.
  client_request_id uuid not null,

  created_at timestamptz not null default now(),

  constraint handover_notes_acknowledged_consistency_check
    check ((acknowledged_at is not null) = (acknowledged_by is not null))
);

-- A request repeated by a client that did not see the answer makes no
-- second note.
create unique index handover_notes_client_request_unique
  on app.handover_notes (tenant_id, business_unit_id, client_request_id);

-- A venue's list: a department's notes, the newest first.
create index handover_notes_tenant_unit_department_written_idx
  on app.handover_notes (tenant_id, business_unit_id, department, written_at desc);

-- A note is marked as read once, for anyone. The grants below already
-- limit the application roles to the two columns; this holds the other
-- half, that the first reader stays the reader.
--
-- SECURITY INVOKER with a pinned search_path, the form of
-- app.check_transaction_balance (financial migration 0015).
create function app.refuse_second_handover_acknowledgement()
returns trigger
language plpgsql
security invoker
set search_path = app, pg_catalog
as $$
begin
  if old.acknowledged_at is not null then
    raise exception 'Handover note % was already marked as read', old.id
      using errcode = '23000', constraint = 'handover_notes_acknowledged_once';
  end if;
  return new;
end;
$$;

create trigger handover_notes_acknowledged_once
  before update on app.handover_notes
  for each row
  execute function app.refuse_second_handover_acknowledgement();

alter table app.handover_notes enable row level security;

create policy tenant_isolation on app.handover_notes
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- A note is written and read, and of a note only that it was read is
-- ever written afterwards. No delete (ADR 0009).
grant select, insert on app.handover_notes to app_user, app_service;
grant update (acknowledged_at, acknowledged_by)
  on app.handover_notes to app_user, app_service;
