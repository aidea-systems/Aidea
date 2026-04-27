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
-- first migration. Schema-level GRANTs live with the migrations that create
-- those schemas; this script does not touch schemas (the `app` schema doesn't
-- yet exist at bootstrap time).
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

-- psql's `:'var'` substitution is suppressed inside dollar-quoted DO blocks,
-- so we use `\gexec`: the SELECT below produces either a CREATE ROLE statement
-- (if the role doesn't exist) or an empty result, and `\gexec` runs whatever
-- the SELECT returned as SQL.

select format('create role %I login password %L', 'app_user', :'app_user_password')
where not exists (select 1 from pg_roles where rolname = 'app_user') \gexec

select format('create role %I login bypassrls password %L', 'app_service', :'app_service_password')
where not exists (select 1 from pg_roles where rolname = 'app_service') \gexec
