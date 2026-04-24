# ADR 0006: Business tables live in the `app` schema

**Status:** Accepted
**Date:** 2026-04-24

## Context

Supabase manages several Postgres schemas: `auth`, `storage`, `realtime`, `extensions`, `vault`, `graphql`, `graphql_public`, and populates `public` with some views. Our business tables need to live somewhere that won't conflict with Supabase platform evolution and makes ownership clear.

The default Postgres schema is `public`. Using it would work, but mixes our tables with anything else that might end up in `public` (Supabase extensions, PostgREST exposures, etc.).

## Decision

All business tables managed by us live in a dedicated `app` schema. The `public` schema remains empty of our tables (used only for Supabase's occasional needs). Supabase-managed schemas (`auth`, `storage`, etc.) are never modified by our migrations.

Rules:

- The first migration in the financial package creates `schema app` if it doesn't exist.
- Every Drizzle table definition uses `appSchema.table(...)` rather than the default `pgTable`.
- Cross-schema queries are allowed (e.g., joining `app.user_tenant_access` to `auth.users` via user_id) but we never create foreign key constraints into Supabase-managed schemas without explicit justification (they can conflict with Supabase migrations).
- The `app` schema is exposed via Supabase's API settings (listed in `supabase/config.toml`) if we want PostgREST access to it, but PostgREST is not our primary API surface.
- Drizzle's migrations table is `app.__drizzle_migrations`, inside the same schema.

## Alternatives considered

- **Use `public`.** Rejected: mixes our tables with Supabase's default surface and leaves no clear "our tables" boundary.
- **Per-module schemas** (e.g., `financial`, `coffee_shop`, `construction`). Attractive for modular ownership, but creates cross-schema join complexity and makes tenant-scoped RLS policies harder to write uniformly. Revisit if the modular boundary needs stronger isolation in the future.

## Consequences

**Positive:**
- Clear ownership line: `app.*` is ours, everything else is Supabase's or Postgres's.
- Easy to list all "our" tables: `\dt app.*` in psql, or filter by schema in Studio.
- Cleaner backup/restore scope if we ever need to dump just business data.

**Negative:**
- Every table reference in SQL must be schema-qualified (`app.legal_entities` not `legal_entities`). Drizzle handles this automatically.
- `search_path` tweaks might be needed for ad-hoc SQL sessions (`set search_path to app, public, extensions`).

**Neutral:**
- Supabase Studio shows schemas distinctly; `app` appears as a top-level group, which is a nice visual.
