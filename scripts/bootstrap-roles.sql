-- Bootstrap script for the application Postgres roles. See ADR 0010.
--
-- Creates two roles distinct from Supabase's managed roles:
--   * app_user    — regular request-handling role; RLS is enforced (no BYPASSRLS).
--   * app_service — privileged role for system jobs and the auth middleware;
--                   has BYPASSRLS so it can read/write across tenants. Every
--                   query made through this role must filter by tenant_id
--                   explicitly — no exceptions.
--
-- Role creation is intentionally separate from schema migrations: migrations
-- only GRANT privileges to roles that are assumed to exist (ADR 0010). This
-- script must be run once per environment by a Postgres superuser BEFORE the
-- first migration.
--
-- IMPORTANT: Local-dev defaults (`app_user_dev`, `app_service_dev`) are fine
-- for local Supabase only. Production MUST override via APP_USER_PASSWORD and
-- APP_SERVICE_PASSWORD environment variables before invoking psql, e.g.:
--
--   APP_USER_PASSWORD='...' APP_SERVICE_PASSWORD='...' \
--     psql "$DATABASE_URL" -f scripts/bootstrap-roles.sql
--
-- These passwords must match what the application's
-- SUPABASE_USER_MODE_DB_URL / SUPABASE_SERVICE_MODE_DB_URL env vars expect.
--
-- Idempotent: safe to re-run. Existing roles are left untouched (passwords are
-- not rotated by re-running — handle rotation explicitly via ALTER ROLE).

\set app_user_password `echo "${APP_USER_PASSWORD:-app_user_dev}"`
\set app_service_password `echo "${APP_SERVICE_PASSWORD:-app_service_dev}"`

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'app_user') then
    execute format('create role app_user login password %L', :'app_user_password');
  end if;
end
$$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'app_service') then
    execute format('create role app_service login bypassrls password %L', :'app_service_password');
  end if;
end
$$;

-- Both roles need to see and reference the `app` schema. Per-table privileges
-- (SELECT/INSERT/UPDATE/...) are granted in the migrations that create those
-- tables.
grant usage on schema app to app_user, app_service;
