# ADR 0004: Shared database with RLS for tenancy

**Status:** Accepted
**Date:** 2026-04-24

## Context

We need multi-tenancy from day one. Our target customers are Croatian SMBs with multi-LOB operations; tenants will not share business data. Tenant isolation is a security boundary.

Earlier discussions favored database-per-tenant for isolation strength and backup/restore ergonomics. With the adoption of Supabase (ADR 0003), this needs revisiting, because Supabase is architecturally designed around shared-DB-with-RLS. Using Supabase against its grain (one project per tenant) loses most of its value: the dashboard becomes tenant-specific, Auth can't span tenants without extra work, and Supabase billing is per-project.

Options considered:

- **One Supabase project, shared DB, RLS for isolation.** Supabase's default posture.
- **One Supabase project per tenant.** Strong isolation; high operational overhead; expensive at scale.
- **One Supabase project, schema-per-tenant.** Awkward with Supabase tooling that assumes `public` / `app`.

## Decision

Single shared Postgres database per environment (dev, staging, prod). Every tenant-scoped table has a `tenant_id` column. Row-Level Security policies enforce isolation. Our API middleware sets `app.current_tenant_id` as a Postgres session variable per request; RLS policies filter by it.

For customers who eventually demand dedicated infrastructure, we provision a separate Supabase project for them. The schema and application code stay the same; routing sends their requests to their project.

Rules for the codebase:

- Every tenant-scoped table has `tenant_id uuid not null`.
- Every tenant-scoped table has RLS enabled and at least one policy filtering on `tenant_id = current_setting('app.current_tenant_id')::uuid`.
- All application queries on behalf of end users go through the user-mode DB connection (respects RLS).
- System queries (migrations, adapter ingestion with explicit tenant resolution, cross-tenant admin jobs) use the service-role connection (bypasses RLS) but must still filter by `tenant_id` explicitly. The middleware contract is: **service-role queries that forget to filter by tenant are security bugs.**
- Every tenant-scoped table has an index on `(tenant_id, ...)` — `tenant_id` leads every composite index on these tables.
- Integration tests verify tenant isolation per-table: insert as tenant A, query as tenant B, assert zero results. This suite is a security test, not an optional test.

## Alternatives considered

- **Project per tenant.** Rejected for MVP due to Supabase cost and operational overhead. Kept as an upgrade path for enterprise customers.
- **Schema per tenant in a shared DB.** Rejected: Supabase's Auth integration, dashboard, and PostgREST assume a small set of schemas. Adding one schema per tenant fights the platform.
- **App-level tenant filtering without RLS.** Rejected: a single forgotten WHERE clause becomes a data leak. RLS is defense in depth.

## Consequences

**Positive:**
- Supabase's dashboard shows all tenant data for ops visibility.
- One migration job per environment.
- Backup/restore at the project level handles all tenants together.
- Auth works uniformly across tenants — one user can have access to multiple tenants if we later build that.

**Negative:**
- RLS policies are extra surface area for bugs. Every new table needs policies.
- A noisy tenant's query load affects others. Monitor and mitigate via query limits or eventually per-tenant project escalation.
- The tenant-context plumbing (AsyncLocalStorage → Postgres session variable) is a hot path and must be reliable.

**Neutral:**
- "Your data is in a shared Postgres instance, isolated by policies enforced by Postgres itself" is our story to customers. Some will be comfortable; some will ask for dedicated project as a paid tier. Both are fine.
