-- Forward-only correction: grant USAGE on the `app` schema to the two
-- application roles. See ADR 0005 (migrations are immutable once committed
-- — corrections are forward-only).
--
-- The original 0000_initial.sql creates the `app` schema but never grants
-- USAGE on it. Per-table grants in 0001 (SELECT/INSERT/UPDATE on tenants
-- and user_tenant_access) are unreachable without schema USAGE: even
-- app_service, which has BYPASSRLS, gets "permission denied for schema app"
-- on a simple `select 1 from app.user_tenant_access limit 1`. BYPASSRLS
-- only skips row-level security; schema USAGE is a separate privilege check.
--
-- Without this fix, Part 2's auth middleware would fail on its first query
-- against user_tenant_access. Verified by attempting `select 1 from
-- app.user_tenant_access limit 1` as app_user before the fix
-- (`permission denied for schema app`) and after (returns empty result).

grant usage on schema app to app_user, app_service;
