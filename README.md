# BI Platform

Modular BI and management platform for multi-LOB companies.

## Getting started

### Prerequisites

- Node 22+ (`.nvmrc` pins the version; use `nvm use` if you have nvm)
- pnpm 9+ (`corepack enable` or `npm install -g pnpm`)
- Docker (the Supabase CLI uses Docker under the hood to run local services)
- A Supabase account (free tier is fine for getting started)

### First-time setup

```bash
# 1. Install dependencies
pnpm install

# 2. Start local Supabase stack (Postgres, Auth, Studio, etc.)
#    First run downloads images; takes a few minutes.
pnpm supabase:start

# 3. Copy env template and fill in the keys from step 2's output
cp .env.example .env
# Edit .env: paste the anon key and service_role key that
# `pnpm supabase:start` printed. Also visible via `pnpm supabase:status`.

# 4. Bootstrap the application database roles (one-time per environment).
#    See "One-time: bootstrap database roles" below.
psql "$DATABASE_URL" -f scripts/bootstrap-roles.sql

# 5. Bootstrap required Postgres extensions (one-time per environment).
#    See "One-time: bootstrap database extensions" below.
psql "$DATABASE_URL" -f scripts/bootstrap-extensions.sql

# 6. Build all packages (the migration and seed scripts import built packages)
pnpm build

# 7. Run migrations
pnpm db:migrate

# 8. Seed development data
pnpm db:seed

# 9. For the web app and the till: their two public settings, then venues
#    and an account to sign in with. Set BI_DEV_USER_EMAIL and
#    BI_DEV_USER_PASSWORD in .env first. See apps/web/README.md. The same
#    seed makes one cafe ready to sell; set BI_DEV_STAFF_PIN (4 to 8 digits)
#    to get a demo waiter to log in as at the till (apps/till/README.md).
cp apps/web/.env.example apps/web/.env.local   # fill in the anon key
set -a; source .env; set +a
pnpm db:seed:organization

# 10. Start the API (:3000), the web app (:5173) and the till (:5174)
pnpm dev
```

### One-time: bootstrap database roles

Before running migrations the first time on any environment, a Postgres
superuser must run [scripts/bootstrap-roles.sql](scripts/bootstrap-roles.sql)
to create the `app_user` and `app_service` Postgres roles. Per ADR 0010, role
creation is intentionally separate from schema migrations — migrations only
`GRANT` privileges to roles that are assumed to exist.

**Local:**

```bash
psql "$DATABASE_URL" -f scripts/bootstrap-roles.sql
```

The local-dev passwords default to `app_user_dev` and `app_service_dev`,
matching the values baked into `.env.example`'s
`SUPABASE_USER_MODE_DB_URL` / `SUPABASE_SERVICE_MODE_DB_URL`.

**Production / hosted Supabase:** override the passwords explicitly via
environment variables before invoking psql:

```bash
APP_USER_PASSWORD='...' APP_SERVICE_PASSWORD='...' \
  psql "$DATABASE_URL" -f scripts/bootstrap-roles.sql
```

Or paste the script into the Supabase project's SQL editor as the `postgres`
superuser, replacing the `\set` lines with literal passwords first. The
passwords must match the application's `SUPABASE_USER_MODE_DB_URL` and
`SUPABASE_SERVICE_MODE_DB_URL` env vars.

The script is idempotent: re-running it leaves existing roles untouched. To
rotate a password, run `ALTER ROLE app_user PASSWORD '...'` explicitly.

### One-time: bootstrap database extensions

Before running migrations the first time on any environment, a Postgres
superuser must run [scripts/bootstrap-extensions.sql](scripts/bootstrap-extensions.sql)
to install required extensions. Per ADR 0014, extension creation is
intentionally separate from schema migrations — extensions are a
cluster-level concern owned by the superuser, and migrations only assume
their presence.

**Local:**

```bash
psql "$DATABASE_URL" -f scripts/bootstrap-extensions.sql
```

**Hosted Supabase:** paste the script into the project's SQL editor as the
`postgres` superuser, or enable `pg_trgm` via the Database → Extensions
UI. Required extensions:

- `pg_trgm` — backs the trigram GIN index used by Party search.

The script is idempotent (`CREATE EXTENSION IF NOT EXISTS`). Migrations
that depend on an extension fail loudly with a named error if it isn't
present, so the bootstrap step is impossible to forget silently.

The API runs on http://localhost:3000.
Supabase Studio (DB browser) runs on http://localhost:54323.

### Daily workflow

```bash
pnpm supabase:start   # if not already running
pnpm dev              # start the API (:3000), the web app (:5173) and the till (:5174) with hot reload
```

To reset the local database (drops everything, re-runs migrations and seeds):

```bash
pnpm supabase:reset
pnpm db:migrate
pnpm db:seed
```

## Repository structure

- `apps/api` - the deployable API process (Fastify).
- `apps/web` - the web app (React and Vite). Its screens arrive piece by piece from a separate repository; it keeps its own TypeScript, test and lint tools. See `apps/web/README.md` and `docs/adr/0021`.
- `apps/till` - the till: a small app for a tablet at the counter (log in with a PIN, open a shift, sell, cancel a receipt, record cash in and out, close the shift). It reads the web app's design system in place and uses the same tools. See `apps/till/README.md`.
- `packages/core` - shared primitives (Money, Result, tenant context, event bus, Supabase client).
- `packages/db` - shared database code: connection factories, tenant-scoped transactions, migration runner.
- `packages/financial` - financial module: ledger, invoices, payments, adapters, migrations.
- `packages/financial-api` - public interface of the financial module (types only).
- `packages/org` - org module: business units (venues) under a legal entity, and the per-unit module switches. See `docs/modules/org.md`.
- `packages/org-api` - the org module's public interface for other modules.
- `packages/catalog` - catalog module: what a business unit sells and at what price. Switchable per business unit. See `docs/modules/catalog.md`.
- `packages/catalog-api` - the catalog module's public interface for other modules.
- `packages/till` - till module: rings up articles in shifts, issues and cancels receipts, posting each sale to the ledger. Switchable per business unit. Fiscalization is simulated. See `docs/modules/till.md` and `docs/adr/0022`.
- `packages/till-api` - the till module's public interface for other modules: having a receipt issued inside the caller's own transaction.
- `packages/table-service` - table-service module: a venue's tables, and what each has ordered until it pays. Switchable per business unit. See `docs/modules/table-service.md` and `docs/adr/0023`.
- `packages/accommodation` - accommodation module: a hotel's room types, rooms, rate plans and reservations, each reservation holding a room; checking guests in and out, the state of each room and the housekeeping tasks that clean it, the guest's bill, paying it at departure and cancelling an invoice: the invoice is a receipt of the till, issued at the reception's own register, and so is its cancellation. Switchable per business unit; depends on `till`. See `docs/modules/accommodation.md`, `docs/adr/0024` and `docs/adr/0025`.
- `packages/tasks` - tasks module: work for the departments of a venue, from asked to done; at a hotel, a guest's request said once at the reception and on housekeeping's list. A task can be about a room or a stay without the module knowing either. Switchable per business unit. See `docs/modules/tasks.md` and `docs/adr/0028`.
- `supabase/` - Supabase CLI configuration and Auth/Storage/Realtime settings.
- `docs/` - architecture, domain model, ADRs, runbooks.

## Database

Postgres is provided by Supabase (locally via `supabase start`, in cloud via a Supabase project). Schema migrations are owned per-module and run via Drizzle. See `docs/adr/0005-drizzle-owned-migrations.md`.

All business tables live in the `app` schema. The `public`, `auth`, `storage`, `realtime`, and `extensions` schemas are managed by Supabase and we don't touch them directly. See `docs/adr/0006-app-schema.md`.

Multi-tenancy is enforced via Postgres Row-Level Security. See `docs/adr/0004-shared-db-rls-tenancy.md`.

## Documentation

- `docs/architecture.md` - system overview.
- `docs/domain-model.md` - financial core domain (prose source of truth).
- `docs/adr/` - architectural decision records.
- `CLAUDE.md` - instructions for Claude Code when working in this repo.

## Development commands

- `pnpm dev` - watch mode for all packages.
- `pnpm test` - run all tests.
- `pnpm typecheck` - TypeScript checks across all packages.
- `pnpm lint` - Biome linting, and oxlint for `apps/web` and `apps/till`.
- `pnpm lint:fix` - auto-fix.
- `pnpm supabase:start` / `supabase:stop` / `supabase:status` - manage local Supabase.
- `pnpm supabase:reset` - wipe local DB and re-run migrations.
- `pnpm db:migrate` - run Drizzle migrations.
- `pnpm db:generate` - generate new migration from schema changes.
- `pnpm db:seed` - seed development data.
- `pnpm db:seed:organization` - venues and sign-in accounts for the web app and the till (an owner, and beside it a receptionist, a housekeeper, a maintenance technician and a till's tablet, each with a narrower role; see the root `.env.example`), and two venues whose tills are ready to sell, a cafe and the bar inside the hotel (placeholder tax rates), and a hotel with 24 rooms, a reception register and sixty reservations around today, with guests in the house: on every run the hotel's stays are walked forward to today. With `BI_DEV_STAFF_PIN` set it also gives each of the two venues eight weeks of sales up to yesterday, on a register that has issued nothing (about five minutes), and has the hotel's receptionist take the payment of every stay that has ended and leave a shift open at the reception; without it those stays leave with their bills open. Local stack only; run after `pnpm db:seed`.
- `pnpm users:add --email <address> --role <role> --at group|company:<id>|unit:<id>` - adds a person: a sign-in account if there is none, the right to enter the tenant, and a role at a place (ADR 0026). Roles: `owner`, `finance`, `general-manager`, `unit-manager`, `venue-manager`, `front-office`, `housekeeping`, `till-device`. `--with-outlets` makes a role at a venue reach its outlets; `--tenant <id>` names another tenant than `BI_DEV_TENANT_ID`. A new account's password is read from `BI_NEW_USER_PASSWORD`; an existing account keeps its own.

## Commits

Conventional Commits with enforced module scopes. See `CLAUDE.md` for the rules.
