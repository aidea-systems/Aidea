-- Trigram GIN index on app.parties for ILIKE-based substring search across
-- legal_name and display_name. Backs the GET /v1/parties ?search= endpoint
-- introduced in Session 1.2b — see ADR 0014 for the read-side conventions
-- (cursor-based pagination, ILIKE + pg_trgm search, min query length 2).
--
-- Requires the pg_trgm extension; created by scripts/bootstrap-extensions.sql.
-- This migration intentionally does not CREATE EXTENSION — extension creation
-- is an environment-level concern (run as the cluster superuser, one-time per
-- environment) separate from schema migrations (run as app_service). The
-- bootstrap script must run before this migration.
--
-- The fail-fast guard below converts "missing extension" from an opaque
-- "operator class gin_trgm_ops does not exist" into a named error pointing
-- at the bootstrap step. Cheap, makes the failure mode obvious, and prevents
-- debugging-by-error-message.
--
-- The index covers both legal_name and display_name in a single multi-column
-- GIN, which suits the OR pattern used by the search query:
--   (legal_name ILIKE '%q%' OR display_name ILIKE '%q%')
-- Postgres can use either column independently from the same index for the
-- bitmap-OR plan that the planner produces for this query shape.

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_trgm') then
    raise exception
      'pg_trgm extension required; run scripts/bootstrap-extensions.sql first';
  end if;
end $$;

create index parties_name_search_trgm
  on app.parties
  using gin (legal_name gin_trgm_ops, display_name gin_trgm_ops);
