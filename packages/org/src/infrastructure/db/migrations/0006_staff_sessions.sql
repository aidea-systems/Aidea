-- app.staff_sessions: a staff member logged in at a business unit, from
-- a PIN check until log-out (ADR 0022, decision 1; docs/modules/org.md,
-- "StaffSession").
--
-- Tenant-scoped. A row is written once and afterwards only ended: there
-- is no is_active and no updated_at, because ended_at is the row's
-- whole lifecycle (the same kind of carve-out from ADR 0009's column
-- set as business_unit_modules). The no-delete rule itself applies.

create table app.staff_sessions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Plain FKs, as on staff_business_units: they guarantee existence,
  -- not same-tenant (FK checks do not go through RLS). A session is only
  -- ever inserted after a PIN check that read both rows under RLS.
  staff_member_id uuid not null
    constraint staff_sessions_staff_member_fk
    references app.staff_members(id),
  business_unit_id uuid not null
    constraint staff_sessions_business_unit_fk
    references app.business_units(id),

  -- SHA-256 of the session's token, as 64 lower-case hex characters.
  -- The token itself is returned once, when the session starts, and is
  -- never stored. It is 32 random bytes, so a plain hash is enough: there
  -- is nothing to guess, unlike a PIN, which is why pins use scrypt.
  token_hash text not null
    constraint staff_sessions_token_hash_format_check
    check (token_hash ~ '^[0-9a-f]{64}$'),

  -- Both from the application's clock at the PIN check. expires_at is a
  -- safety net for a tablet nobody logged out of. The length of a
  -- session is STAFF_SESSION_MAX_AGE_MS in
  --   packages/org/src/domain/staff-session.ts
  started_at timestamptz not null,
  expires_at timestamptz not null,

  -- Null while the session is open. ended_reason is a closed set, paired
  -- with STAFF_SESSION_END_REASONS in the same file. Adding a reason
  -- (ADR 0012): update that list, and a migration that recreates the
  -- CHECK below.
  ended_at timestamptz,
  ended_reason text,

  created_at timestamptz not null default now(),

  constraint staff_sessions_expiry_check
    check (expires_at > started_at),
  constraint staff_sessions_ended_reason_check
    check (ended_reason is null or ended_reason in ('logout', 'pin_changed')),
  constraint staff_sessions_ended_consistency_check
    check ((ended_at is null) = (ended_reason is null))
);

-- How a session is found: by the hash of the token a request carries.
-- Unique, so one token can never name two sessions.
create unique index staff_sessions_tenant_token_hash_unique
  on app.staff_sessions (tenant_id, token_hash);

-- "The open sessions of this staff member", for ending them all when
-- their PIN changes.
create index staff_sessions_tenant_staff_open_idx
  on app.staff_sessions (tenant_id, staff_member_id)
  where ended_at is null;

alter table app.staff_sessions enable row level security;

create policy tenant_isolation on app.staff_sessions
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.staff_sessions to app_user, app_service;
-- No DELETE per ADR 0009.
