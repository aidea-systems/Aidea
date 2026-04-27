# ADR 0003: Supabase as managed platform

**Status:** Accepted
**Date:** 2026-04-24

## Context

We need Postgres, authentication, and basic infrastructure. For an MVP targeting a single customer with a near-term pitch, we want to spend engineering time on the domain (ledger, adapters, LOB modules) rather than on auth systems, user management, password reset flows, JWKS rotation, and database operations.

Options considered:

- **Bare Postgres (self-hosted or managed like RDS) + build our own auth.** Most flexible, most work.
- **Bare Postgres + Auth0/Clerk/WorkOS.** Auth is solved but still separate infrastructure to integrate.
- **Supabase.** Managed Postgres + built-in auth + RLS + dashboard + realtime, all in one.
- **Firebase.** Not Postgres; NoSQL. Wrong fit for a ledger.

## Decision

Use Supabase as the managed platform for Postgres and authentication. Treat it as managed infrastructure, not as a framework - our application architecture (modular monolith, domain-driven service layer) is independent of Supabase and would work against any Postgres.

Specifically:

- **Postgres**: Supabase-managed, both locally (via Supabase CLI) and in cloud environments (dev, staging, prod as separate projects).
- **Auth**: Supabase Auth for user management and JWT issuance. Our API verifies JWTs against Supabase's JWKS.
- **Dashboard (Supabase Studio)**: used for ops and debugging.
- **RLS**: used for tenant isolation (see ADR 0004).
- **PostgREST**: not used as primary API surface. Our Fastify API is the primary interface. PostgREST may be used for specific read-heavy dashboards later.
- **Edge Functions**: not used. Our logic lives in the Fastify API.
- **Realtime**: not used initially. May be adopted later for live dashboards.
- **Storage**: not used initially. May be adopted for document attachments.

## Alternatives considered

- **Bare Postgres (Hetzner-managed or similar) + Clerk for auth.** Would give stronger control but adds two vendors instead of one, and the auth integration effort is non-trivial. Saved for the case where we outgrow Supabase's constraints.
- **AWS RDS + Cognito.** AWS-native path; heavier operational footprint for our scale. Revisit if we ever need AWS-specific compliance posture.
- **Neon + Clerk.** Neon is a strong Postgres option; pairing with Clerk works. Close to Supabase in ergonomics. We're picking Supabase mainly because the integrated RLS+Auth+Studio story saves integration effort, not because Neon is inferior.

## Consequences

**Positive:**
- No auth system to build. Password reset, email verification, OAuth providers come for free.
- Local development parity via Supabase CLI - local stack mirrors cloud.
- Dashboard access for ops without building admin UI.
- Single vendor for MVP-stage operational concerns.

**Negative:**
- Platform lock-in for auth. Migrating off Supabase Auth later means re-issuing credentials to all users.
- RLS as tenancy mechanism means every table and every query must cooperate. See ADR 0004.
- Supabase's architectural opinions (RLS-first, PostgREST-friendly schema design) sometimes push against our domain-first approach. We accept this tension; where they conflict, domain correctness wins.

**Neutral:**
- Supabase CLI version must be pinned and updated deliberately.
- Staging and production are separate Supabase projects (separately billed).
- Supabase-managed schemas (`auth`, `storage`, `realtime`, `extensions`, `vault`) are off-limits for our migrations. We own only the `app` schema (see ADR 0006).
