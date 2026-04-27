-- Forward-only correction per ADR 0005. The 0001 migration created the
-- user_can_see_own_access policy with the strict single-argument form
-- `current_setting('app.current_user_id')::uuid`. That form raises
-- `unrecognized configuration parameter` when the GUC is unset, and
-- Postgres evaluates the USING expression during query planning for
-- every SELECT against the table — including queries against an empty
-- table that should return zero rows.
--
-- The two-argument form `current_setting('app.current_user_id', true)`
-- returns NULL when the GUC is unset. `user_id = NULL` is NULL (not
-- true), so the policy correctly matches no rows and the query returns
-- empty without erroring. Inside a withTenantTx frame the GUC is set,
-- so behavior is unchanged on the happy path.
--
-- This matches ADR 0010's intent: "a user with no context sees
-- nothing," not "a user with no context errors." Verified after this
-- migration: `select count(*) from app.user_tenant_access` as app_user
-- with no GUC set returns 0 rows cleanly.

drop policy user_can_see_own_access on app.user_tenant_access;

create policy user_can_see_own_access on app.user_tenant_access
  for select to app_user
  using (user_id = current_setting('app.current_user_id', true)::uuid);
