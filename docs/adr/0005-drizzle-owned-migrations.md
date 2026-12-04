# ADR 0005: Drizzle-owned migrations against Supabase Postgres

**Status:** Accepted
**Date:** 2026-04-24

## Context

We use Supabase (ADR 0003), which ships a CLI with its own migration workflow under `supabase/migrations/`. We also use Drizzle ORM for type-safe database access, which has its own migration tooling (Drizzle Kit). We need to pick one to own schema evolution for our business tables.

Having two migration systems operating on the same database is a recipe for drift, conflicts, and confusion.

Options considered:

- **Supabase CLI owns all migrations.** Standard Supabase workflow. `supabase db diff` auto-generates SQL from schema changes.
- **Drizzle Kit owns migrations for business tables; Supabase CLI owns migrations for Supabase-managed schemas.**
- **Hand-written SQL migrations run by a custom runner.**

## Decision

Drizzle Kit owns all migrations for the `app` schema (our business tables). The Supabase CLI continues to manage migrations for its own schemas (`auth`, `storage`, `realtime`, etc.) - we don't touch those.

Migration files live in `packages/financial/src/infrastructure/db/migrations/` (and equivalent per-module locations when other modules introduce schema). The migration runner is `packages/financial/src/infrastructure/db/migrate.ts`, invoked via `pnpm db:migrate`.

The `supabase/migrations/` directory exists but is empty for our own changes. We do not use `supabase db diff` for our business schema.

Rules:

- Every schema change goes through Drizzle's schema definitions (`schema.ts`), then `pnpm db:generate` produces a migration SQL file, which we **review before committing**.
- Generated migrations are not run until they're reviewed and merged. The review is non-negotiable - auto-generated migrations occasionally do destructive things you don't want.
- Migrations are per-module. When `module-inventory` adds tables, its migrations live in its own package.
- Migration ordering across modules is handled by timestamps in filenames; there is a single migrations journal table (`app.__drizzle_migrations`) that tracks what has been applied.
- The migration runner uses the service-role connection (bypasses RLS) because migrations need to create tables and policies.

## Alternatives considered

- **Supabase CLI for everything.** Rejected: mixing our business schema migrations with Supabase's platform migrations blurs ownership. Our migrations would sit in `supabase/migrations/` alongside whatever Supabase writes there for its own concerns. Tracking what's "ours" vs what's "Supabase's" becomes ambiguous.
- **Hand-written SQL only.** Rejected: type-safe queries via Drizzle require its schema definitions anyway. Duplicating schema in hand-written SQL + Drizzle types is wasted effort.

## Consequences

**Positive:**
- Clear ownership: if it's in `packages/*/migrations/`, it's ours. If it's in `supabase/migrations/`, it's Supabase's (and probably empty).
- Modular monolith principle extends to migrations - each module ships its own.
- Type-safe schema in TypeScript; migrations generated from it.
- SQL files are reviewable in PRs.

**Negative:**
- Two tools (Drizzle Kit and Supabase CLI) for different purposes. Developers need to know which does what.
- Supabase dashboard sees tables created by Drizzle but can't "see" their TypeScript schema source.
- If we ever need Supabase CLI features that assume Supabase-managed migrations (like branching with data), we'd need to adapt.

**Neutral:**
- Cross-module migration coordination is handled by timestamp ordering + the journal. Works but worth watching as modules grow.

## Journal tables per module (added 2026-12-04, ADR 0018)

The rule above that there is "a single migrations journal table" is replaced. Drizzle's migrator applies only migrations newer than the latest row in the journal table it is given, so with one shared table a module's migration that is older than another module's latest one would be skipped without an error.

Each module that owns tables now has its own migrations folder and its own journal table, `app.__drizzle_migrations_<key>`, and the runner applies modules in dependency order. The existing migrations and their journal `app.__drizzle_migrations` are unchanged and belong to `financial`. The runner itself moves from `packages/financial` to the shared `@bi/db` package, and the `pnpm db:migrate` entry point is `apps/api/src/migrate.ts`, the one place that knows every module. See ADR 0018 for the full decision.
