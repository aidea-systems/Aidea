# Supabase migration — file-by-file changes to the original setup plan

This document lists exactly which files from the original repository setup plan need to be **deleted**, **changed**, or **added** to switch from Docker Postgres to Supabase. Follow the phases in order.

## Summary

**Files deleted:** 1
- `docker-compose.yml`

**Files changed:** 7
- `package.json` (root) — scripts updated
- `.gitignore` — Supabase artifacts added
- `.env.example` — Supabase env vars
- `apps/api/package.json` — dependencies updated
- `packages/financial/package.json` — dependencies updated
- `.github/workflows/ci.yml` — spins up local Supabase
- `README.md` — Supabase setup instructions

**Files added:** 14
- `supabase/config.toml` — Supabase CLI config
- `supabase/.gitignore` — Supabase CLI ignores
- `packages/financial/drizzle.config.ts` — Drizzle config
- `packages/financial/src/infrastructure/db/client.ts` — DB client factory
- `packages/financial/src/infrastructure/db/migrate.ts` — migration runner
- `packages/financial/src/infrastructure/db/schema.ts` — schema placeholder
- `packages/financial/src/infrastructure/db/migrations/0000_initial.sql` — first migration
- `packages/core/src/supabase-client.ts` — Supabase JS client factory
- `packages/core/src/tenant-context.ts` — AsyncLocalStorage for tenant
- `apps/api/src/http/middleware/auth.ts` — JWT verification middleware
- `docs/adr/0003-supabase-platform.md`
- `docs/adr/0004-shared-db-rls-tenancy.md`
- `docs/adr/0005-drizzle-owned-migrations.md`
- `docs/adr/0006-app-schema.md`

**Files unchanged** (everything else from the original plan):
- `.nvmrc`, `.editorconfig`, `tsconfig.base.json`, `biome.json`
- `commitlint.config.js`, `.husky/*`
- `pnpm-workspace.yaml`, root `tsconfig.json`
- All package `tsconfig.json` files
- All package `package.json` files for `core`, `financial-api`, `module-*`
- `apps/api/src/main.ts` (minimal scaffold is fine; we'll wire auth in as a separate session)
- `.github/pull_request_template.md`, `.github/ISSUE_TEMPLATE/*`
- `.vscode/*`
- `CLAUDE.md`, `docs/architecture.md`, `docs/domain-model.md`
- ADRs 0001 (modular monolith), 0002 (double-entry), 0007 (outbox), 0008 (source record)
