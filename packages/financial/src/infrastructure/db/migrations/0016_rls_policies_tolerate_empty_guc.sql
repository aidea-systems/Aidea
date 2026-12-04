-- RLS policies: treat an empty tenant/user GUC the same as an unset one.
--
-- Every policy so far cast the GUC straight to uuid:
--
--   tenant_id = current_setting('app.current_tenant_id', true)::uuid
--
-- The two-argument current_setting returns NULL when the GUC has never
-- been set on the connection, so a query with no tenant context matches
-- no rows. That is the behaviour ADR 0010 asks for: "a user with no
-- context sees nothing", not an error.
--
-- It only holds on a connection that has never run a tenant transaction.
-- withTenantTx sets the GUC with set_config(name, value, true), which is
-- transaction-local. When that transaction ends, Postgres does not put
-- the GUC back to "never set": it reads as the empty string from then on.
-- ''::uuid raises "invalid input syntax for type uuid", so on a pooled
-- connection - every connection after its first tenant transaction - a
-- query outside a tenant transaction failed instead of returning nothing.
-- No rows were ever exposed, but the documented behaviour was wrong and
-- the error was confusing. Found 2026-12-04; reproduced in psql.
--
-- nullif(..., '') maps the empty string back to NULL before the cast.
-- This is now the required form for every policy; see "Required RLS" in
-- CLAUDE.md and the amendment to ADR 0010.
--
-- ALTER POLICY replaces the expressions in place. Policy names, the
-- command they apply to and the roles they are granted to do not change.
--
-- This migration covers the tables whose migrations live in this folder.
-- Tables of other modules are altered by a migration in their own folder.

alter policy tenant_isolation on app.legal_entities
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

alter policy tenant_isolation on app.parties
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

alter policy tenant_isolation on app.party_tax_ids
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

alter policy tenant_isolation on app.accounts
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

alter policy tenant_isolation on app.bank_accounts
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

alter policy tenant_isolation on app.periods
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

alter policy tenant_isolation on app.source_records
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

alter policy tenant_isolation on app.transactions
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

alter policy tenant_isolation on app.transaction_legs
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- Control-plane: a user sees their own access rows. SELECT-only policy,
-- so there is no WITH CHECK to replace. Same GUC behaviour, on
-- app.current_user_id.
alter policy user_can_see_own_access on app.user_tenant_access
  using (user_id = nullif(current_setting('app.current_user_id', true), '')::uuid);
