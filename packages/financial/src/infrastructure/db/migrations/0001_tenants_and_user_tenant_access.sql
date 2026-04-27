-- Control-plane tables for multi-tenant access control. See ADR 0010.
--
-- These tables do NOT carry tenant_id (per ADR 0010 they are control-plane,
-- not tenant-scoped):
--   * app.tenants            — the tenants registry itself.
--   * app.user_tenant_access — maps Supabase auth.users to tenants with roles.
--
-- Both tables enable RLS. tenants has no policy (deny-by-default per ADR 0010
-- — only app_service via BYPASSRLS reads it). user_tenant_access has a
-- forward-looking policy that lets app_user see only their own access rows.
-- In MVP, the auth middleware reads user_tenant_access via service-mode; the
-- app_user policy is for future user-facing list endpoints.
--
-- DELETE is intentionally not granted to either role on these control-plane
-- tables. Removing a tenant or revoking a user's access is not a normal CRUD
-- operation and will be designed explicitly when first needed (likely as a
-- soft-delete via is_active for user_tenant_access, plus a heavier archival
-- workflow for tenants).

-- -----------------------------------------------------------------------------
-- app.tenants
-- -----------------------------------------------------------------------------

create table app.tenants (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table app.tenants enable row level security;

-- No policy — deny-by-default. Only app_service (BYPASSRLS) reads/writes.
grant select, insert, update on app.tenants to app_service;

-- -----------------------------------------------------------------------------
-- app.user_tenant_access
-- -----------------------------------------------------------------------------
-- user_id is an application-level reference to auth.users(id), not a hard FK.
-- Per the project conventions (CLAUDE.md), we avoid FK constraints into
-- Supabase-managed schemas because they are fragile when Supabase evolves
-- those schemas.

create table app.user_tenant_access (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  tenant_id uuid not null references app.tenants(id),
  roles text[] not null default '{}'::text[],
  is_active boolean not null default true,
  deactivated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_tenant_access_user_id_tenant_id_unique unique (user_id, tenant_id)
);

comment on column app.user_tenant_access.user_id is
  'Application-level reference to auth.users(id). Not a hard FK because auth.* is Supabase-managed.';

alter table app.user_tenant_access enable row level security;

-- Forward-looking policy: lets a user see their own access rows when reading
-- via app_user. The MVP auth middleware reads via app_service (cross-tenant by
-- design), so this policy doesn't gate anything yet — it lights up when a
-- user-facing "list my tenants" endpoint is added.
create policy user_can_see_own_access on app.user_tenant_access
  for select to app_user
  using (user_id = current_setting('app.current_user_id')::uuid);

grant select, insert, update on app.user_tenant_access to app_service;
grant select on app.user_tenant_access to app_user;
