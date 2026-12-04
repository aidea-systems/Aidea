-- RLS policy on app.business_units: treat an empty tenant GUC the same
-- as an unset one.
--
-- Same change, for the same reason, as migration
-- 0016_rls_policies_tolerate_empty_guc in the financial module; the full
-- explanation is there. In short: after any tenant transaction has run
-- on a connection, current_setting('app.current_tenant_id', true) reads
-- as '' rather than NULL, and ''::uuid raises instead of matching no
-- rows. nullif(..., '') restores "no context sees nothing" (ADR 0010).
--
-- Each module alters the policies of its own tables, so this lives here
-- and not in the financial module's migration.

alter policy tenant_isolation on app.business_units
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);
