# ADR 0010: Multi-tenant access control — roles, RLS, and tenant context

**Status:** Accepted
**Date:** 2026-04-27

## Context

ADR-004 established that we use a shared Postgres database with row-level security for tenant isolation. That ADR settled the *what*; this ADR settles the *how*. Specifically:

- Which Postgres roles connect for which kinds of work.
- How tenant context is propagated from an authenticated HTTP request down to the SQL layer.
- How non-tenant-scoped tables (the tenants registry itself, the user-to-tenant mapping) fit into the RLS model.
- What "deny by default" means concretely for tables we add later.

These questions are interdependent: the role split shapes the RLS policies; the RLS policies dictate what context the database needs at query time; the context-propagation mechanism dictates the helper API every repository uses.

Supabase ships a `service_role` Postgres role that bypasses RLS broadly across `auth`, `storage`, `realtime`, and other managed schemas. Using it as our service-mode principal would conflate "our application's privileged work" with "platform-level superuser access," and would force every RLS policy on our tables to either include a service-role exemption clause or rely on `service_role`'s blanket bypass. Both options spread security-relevant logic across many policies.

We also need an unambiguous identity for system-originated work — adapter ingestion runs, scheduled jobs, opening-balance imports — which has a tenant context but no human actor. Audit columns (`created_by`) and any future RLS policies keyed on the acting user need a value to record.

## Decision

### Two Postgres roles

We define two application Postgres roles, distinct from Supabase's managed roles:

- **`app_user`** — does not have `BYPASSRLS`. Used by the user-mode connection pool. Every query through this role is subject to RLS.
- **`app_service`** — has `BYPASSRLS` on the `app` schema. Used by the service-mode connection pool: migrations, adapter ingestion, scheduled jobs, cross-tenant maintenance, and the auth middleware (which is necessarily cross-tenant).

Both roles are granted appropriate `USAGE` and table privileges on the `app` schema and nothing else; they have no privileges in `auth`, `storage`, or other Supabase-managed schemas.

Roles are created out-of-band via a bootstrap script (`scripts/bootstrap-roles.sql`), run once per environment by a Postgres superuser. Migrations only `GRANT` privileges to roles that are assumed to exist. This keeps role creation conceptually distinct from schema evolution.

### Two table categories

Every table in the `app` schema falls into one of two categories, and the category is decided when the table is added.

- **Tenant-scoped tables** carry `tenant_id uuid not null` and have an RLS policy of the form `tenant_id = current_setting('app.current_tenant_id')::uuid`. This is the default category for business entities (LegalEntity, Party, Account, etc.).
- **Control-plane tables** do not carry a `tenant_id`. They model cross-tenant concerns: the tenants registry itself, the user-to-tenant access mapping, future billing or operator-level audit logs. Their RLS shape varies and is decided per-table.

A new table must be classified as one or the other when it's added. Tables that "logically belong to a tenant but happen not to have `tenant_id`" do not exist.

### Deny-by-default RLS

Every table in the `app` schema has `ENABLE ROW LEVEL SECURITY` set, regardless of whether it has any policies. The absence of a policy means `app_user` sees no rows; only `app_service` (via `BYPASSRLS`) can read or write.

This makes "I forgot to write the policy" a safe failure mode rather than an unsafe one. Adding a permissive policy is the explicit act; the default is locked down.

### Dual-GUC tenant context

Two Postgres GUCs are set together at the start of every transaction touching tenant-scoped or actor-aware data:

- `app.current_tenant_id` — the tenant the operation is acting on behalf of.
- `app.current_user_id` — the principal performing the operation. For requests from real users, this is the Supabase `auth.users.id`. For system-originated work, this is the `SYSTEM_ACTOR_ID` sentinel.

Both are set via `set_config(name, value, true)`. The `true` makes them transaction-scoped, which is the only safe choice given that connections are pooled and reused across requests.

We use our own GUC for the user ID rather than `auth.uid()` so that authentication remains a single explicit step (the middleware) rather than an implicit dependency on Supabase's JWT plumbing being correctly wired into every connection. This also means the same context mechanism works identically for system actors, where `auth.uid()` would be unset.

### Helpers

Two helpers, both in `@bi/financial/src/infrastructure/db/`:

- `withTenantTx(db, fn)` — user-mode. Reads `TenantContext` from AsyncLocalStorage, opens a transaction, sets both GUCs, runs `fn(tx)`. Fails loudly if no context is present.
- `withExplicitTenant(db, tenantId, actorId, fn)` — service-mode. Takes both IDs as explicit parameters because there's no AsyncLocalStorage frame in adapters or jobs. Sets both GUCs even though service-mode bypasses RLS, so audit triggers and any non-RLS tenant-aware logic still has the context.

Direct `set_config` calls outside these helpers are forbidden. They are the only sanctioned mechanism.

### Tenant context propagation

`TenantContext` lives in `@bi/core/runtime`:

```ts
type TenantContext = {
  tenantId: string;
  userId: string;
  roles: string[];
};
```

It is propagated via Node's AsyncLocalStorage, populated by the auth middleware, and read inside `withTenantTx`. The package layout encodes the conceptual split — `core/values/` holds value types (Money, Result, Currency, Oib); `core/runtime/` holds infrastructural primitives (tenant context, the system actor sentinel).

### System actor sentinel

A constant `SYSTEM_ACTOR_ID = '00000000-0000-0000-0000-000000000001'` is defined in `@bi/core/runtime`. It is the value of `app.current_user_id` for all system-originated operations: adapter ingestion, scheduled jobs, opening-balance imports, period closing, fixture loading.

We do not insert a corresponding row into `auth.users`. The sentinel is an application-layer convention; it never authenticates, never logs in, and is not a Supabase principal. Audit columns and `created_by` fields recording this value mean "performed by a system actor, not a human."

`user_tenant_access` never has a row for the sentinel. RLS policies keyed on `app.current_user_id` would therefore return zero rows for system actors via user-mode — which is fine, because system actors always run via service-mode, which bypasses RLS.

### Auth middleware

The Fastify auth middleware:

1. Extracts the JWT from the `Authorization` header.
2. Verifies it using `jose` against Supabase's JWKS endpoint, checking issuer and audience.
3. Reads `user_tenant_access` for the user via the service-mode connection. The middleware is the auth boundary; it inherently runs cross-tenant before tenant context exists, so service-mode is correct here.
4. Resolves the tenant:
   - User has access to exactly one tenant: that tenant is selected automatically.
   - User has access to multiple tenants and the request includes an `x-tenant-id` header for one of them: that tenant is selected.
   - User has access to multiple tenants and no header: respond `400 Bad Request` with a structured error body containing `available_tenant_ids` (the user knows which to send).
   - Header references a tenant the user does not have access to: respond `403 Forbidden` with no information about whether the tenant exists.
   - User has access to no tenants: respond `403 Forbidden`.
5. Constructs `TenantContext` and wraps the rest of the request handler in `runWithTenantContext(ctx, () => ...)`.

A dev-mode bypass exists for local development. It is gated on both `NODE_ENV !== 'production'` *and* an explicit `BI_DEV_AUTH_BYPASS=1` environment variable. Both must be true. The bypass synthesizes a `TenantContext` from environment variables (`BI_DEV_TENANT_ID`, `BI_DEV_USER_ID`) and skips JWT verification entirely.

### Specific table decisions

- **`app.tenants`** — control-plane. RLS enabled, no permissive policy. Accessed only via service-mode in MVP. A future "list my tenants" endpoint, if added, will read it via service-mode through a join on `user_tenant_access`.
- **`app.user_tenant_access`** — control-plane. RLS enabled, with a policy `user_id = current_setting('app.current_user_id')::uuid` for future user-mode use. In MVP, only the auth middleware reads this table, and it does so via service-mode. The policy is forward-looking.

## Alternatives considered

- **Use Supabase's `service_role` directly as the service-mode principal.** Rejected. `service_role` has cluster-wide reach including `auth.*` and `storage.*` schemas we do not want our application code touching. A purpose-built `app_service` role keeps blast radius small.
- **Use `auth.uid()` for the user GUC instead of our own `app.current_user_id`.** Rejected. Couples our entire access control surface to Supabase's JWT plumbing being correctly threaded through every connection. Our own GUC keeps authentication a single explicit step (the middleware) and works identically for system actors.
- **Per-policy service-role exemption clauses** (`tenant_id = ... OR current_user = 'service_role'`). Rejected. Spreads security-relevant logic across every policy. Role-level `BYPASSRLS` is a single decision in one place.
- **DB-per-tenant.** Rejected by ADR-004.
- **Insert a real `auth.users` row for the system actor.** Rejected. `auth.users` is Supabase's; we do not own its lifecycle, and a logical principal that could theoretically authenticate is a meaningful security surface for no benefit. The sentinel UUID with documented semantics is cleaner.
- **`auth.users` row for system actor with login disabled.** Rejected for the same reason — having anything in `auth.users` for a non-human actor invites confusion and depends on Supabase-specific configuration to keep it non-loginable.

## Consequences

**Positive:**
- Clear separation between user-mode and service-mode at the role level.
- Deny-by-default makes "forgot to add a policy" a safe failure mode.
- Authentication is a single explicit step; the GUC values are set by code we own.
- The `SYSTEM_ACTOR_ID` sentinel gives audit columns and future RLS policies a stable value for system work.
- Migrating off Supabase in the future is easier — we'd lose `auth.users` and JWKS, but the role split, RLS shape, and tenant context mechanism are platform-portable.

**Negative:**
- Bootstrap script for roles is one more thing to set up per environment. Documented in the runbook; one-time per environment.
- Hosted Supabase requires running the bootstrap script via the SQL editor as the postgres superuser. This is friction at deployment time but acceptable.
- The `SYSTEM_ACTOR_ID` sentinel is a magic value that callers must remember to use for system work. Misuse (forgetting it, using a different UUID) is a category of bug; we mitigate by exporting the constant from a single place and forbidding raw UUID literals for actor IDs in code review.
- Every tenant-scoped query incurs the overhead of an explicit transaction, even for single-row reads. Acceptable; the GUC mechanism is correct only inside a transaction with `set_config(..., true)`.

**Neutral:**
- Future control-plane tables (billing, operator audit logs, feature flags) follow the same classification step. The ADR establishes the category; per-table RLS shape is decided when the table is added.
- ADR-004 (RLS for tenancy) and this ADR together fully specify the multi-tenant access model. ADR-004 covers the principle; this one covers the mechanism.

## Policy expression: nullif before the cast (added 2026-12-04)

The policy form above casts the GUC straight to uuid. That returns no rows only on a connection that has never set the GUC. `set_config(name, value, true)` is transaction-local, and when the transaction ends Postgres leaves the GUC reading as the empty string on that connection rather than NULL. `''::uuid` raises `invalid input syntax for type uuid`, so on a pooled connection a query outside a tenant transaction failed instead of matching nothing. No rows were exposed, but "a user with no context sees nothing" was not what happened.

Every policy now uses

    tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid

and the `user_tenant_access` policy the same with `app.current_user_id`. Existing policies were converted by migration `0016_rls_policies_tolerate_empty_guc` (financial) and `0001_rls_policy_tolerates_empty_guc` (org). `apps/api/test/rls-policies.integration.test.ts` checks every policy in the `app` schema, across modules, and checks that a reused connection sees no rows outside a tenant transaction.

## The `roles` array carries nothing (added 2026-12-14)

This ADR put a `roles` array on `app.user_tenant_access` and on `TenantContext`, for an authorization layer to read later. That layer exists now (ADR 0026) and does not read it: a flat list per tenant cannot say "manager at this venue, staff at that one". What a user may do is in `app.access_grants`, a role at a place, read on every request.

The column and the field stay, so that nothing built on the context changes. Nothing may decide anything from them. The access row keeps its one job, which is this ADR's: it says which tenant a user may enter.
