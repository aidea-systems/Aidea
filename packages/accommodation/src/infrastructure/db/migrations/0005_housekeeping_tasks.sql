-- Accommodation, migration 0005: housekeeping tasks.
--
-- Rules: docs/modules/accommodation.md, "HousekeepingTask";
-- docs/adr/0024-accommodation-reservations.md, "Housekeeping: cleaning
-- tasks (2026-12-14)".
--
-- A housekeeping task is one clean of one room. One is written in the
-- transaction that makes a room dirty, so a room is dirty exactly when
-- it has a task that is not finished. Finishing a task makes the room
-- clean; inspecting it makes the room inspected.
--
-- Foreign keys point to app.staff_members (org), a module that
-- accommodation declares as a dependency.

-- ============================================================================
-- 1. A room can be named together with its business unit
-- ============================================================================
--
-- So that a task's room is a room of the task's own venue, by a
-- composite foreign key, the way a reservation's is.

create unique index rooms_id_business_unit_unique
  on app.rooms (id, business_unit_id);

-- ============================================================================
-- 2. app.housekeeping_tasks
-- ============================================================================

create table app.housekeeping_tasks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  business_unit_id uuid not null,
  room_id uuid not null,

  -- What kind of clean. Paired with HOUSEKEEPING_TASK_KINDS in
  --   packages/accommodation/src/domain/housekeeping-task.ts
  -- Only the full clean of an empty room exists so far. A clean for a
  -- guest who is staying on is added here, and to that constant, in a
  -- new migration, when the hotel's rule for it is decided.
  kind text not null
    constraint housekeeping_tasks_kind_check
    check (kind in ('checkout')),

  -- Paired with HOUSEKEEPING_TASK_STATUSES in the same file: change
  -- both, in a new migration. The strings are the frontend's.
  status text not null default 'pending'
    constraint housekeeping_tasks_status_check
    check (status in ('pending', 'in-progress', 'done', 'inspected')),

  -- The stay whose guest left the room, when that is what dirtied it.
  reservation_id uuid,

  -- The staff member it is given to. A name on the board: a staff
  -- member is not a sign-in account. That the person works at this
  -- venue is checked when the task is assigned; the foreign key does
  -- not go through RLS, so that check is also what keeps it in the
  -- tenant.
  assignee_staff_member_id uuid
    constraint housekeeping_tasks_assignee_fk
    references app.staff_members(id),

  started_at timestamptz,

  -- When it was finished and which signed-in user said so.
  completed_at timestamptz,
  completed_by uuid,

  -- Something the clean found, in words. The length is paired with
  -- HOUSEKEEPING_ISSUE_MAX_LENGTH in the same file.
  issue text
    constraint housekeeping_tasks_issue_check
    check (issue is null or (issue = btrim(issue) and char_length(issue) between 1 and 500)),

  inspected_at timestamptz,
  inspected_by uuid,

  -- A user's id, or the system actor's for a task the migration wrote.
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Finished exactly when it says so, by someone.
  constraint housekeeping_tasks_completed_consistency_check
    check (
      (completed_at is not null) = (status in ('done', 'inspected'))
      and (completed_by is not null) = (completed_at is not null)
    ),
  constraint housekeeping_tasks_inspected_consistency_check
    check (
      (inspected_at is not null) = (status = 'inspected')
      and (inspected_by is not null) = (inspected_at is not null)
    ),
  -- An issue is something a finished clean found.
  constraint housekeeping_tasks_issue_when_finished_check
    check (issue is null or completed_at is not null),

  constraint housekeeping_tasks_room_in_business_unit_fk
    foreign key (room_id, business_unit_id)
    references app.rooms(id, business_unit_id),
  constraint housekeeping_tasks_reservation_in_business_unit_fk
    foreign key (reservation_id, business_unit_id)
    references app.room_reservations(id, business_unit_id)
);

-- A room has one clean to do at a time. This is also what makes
-- "write a task when a room becomes dirty" safe to ask twice.
create unique index housekeeping_tasks_one_open_per_room
  on app.housekeeping_tasks (room_id)
  where status in ('pending', 'in-progress');

-- The board: a venue's tasks by status, and the newest first.
create index housekeeping_tasks_tenant_unit_status_idx
  on app.housekeeping_tasks (tenant_id, business_unit_id, status, created_at desc);

create index housekeeping_tasks_tenant_room_idx
  on app.housekeeping_tasks (tenant_id, room_id, created_at desc);

alter table app.housekeeping_tasks enable row level security;

create policy tenant_isolation on app.housekeeping_tasks
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- A task is written and read, and of a task only its progress changes:
-- which room it is, what kind of clean and who made it are fixed. No
-- delete (ADR 0009).
grant select, insert on app.housekeeping_tasks to app_user, app_service;
grant update (
  status,
  assignee_staff_member_id,
  started_at,
  completed_at,
  completed_by,
  issue,
  inspected_at,
  inspected_by,
  updated_at
) on app.housekeeping_tasks to app_user, app_service;

-- ============================================================================
-- 3. A task for every room that is dirty now
-- ============================================================================
--
-- From here on a room is dirty exactly when it has a task that is not
-- finished. Rooms that were dirty before this migration get theirs
-- here, made by the system actor (SYSTEM_ACTOR_ID in @bi/core). Which
-- stay left each of them dirty is not known, so none is named.

insert into app.housekeeping_tasks (tenant_id, business_unit_id, room_id, kind, status, created_by)
select r.tenant_id, r.business_unit_id, r.id, 'checkout', 'pending',
       '00000000-0000-0000-0000-000000000001'
from app.rooms r
where r.housekeeping_status = 'dirty';
