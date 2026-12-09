# CLAUDE.md - Working with this repository

Read this at the start of every session. Skim section headers; re-read in full when context feels off.

---

## What this is

A modular business management platform for owners who run several lines of business (for example a cafe, a restaurant and a construction company under common ownership). The owner sees how all of them are doing in one place. See `docs/architecture.md` for the big picture.

**A business joins in one of two modes** (ADR 0017). *Native*: it runs on our operational modules (till, table service, ...) and we are the system of record for what they produce, including fiscalized receipts. *Connected*: it keeps its existing system and a connector mirrors the data in via SourceRecord. Both end in the same ledger, which is what the owner's overview reads. Native modules come first; a connector is built when a customer needs one.

**Operational features are small capability modules, switched on per business unit** (ADR 0018). There is no module per type of business: a cafe, a restaurant or a night club is a preset of capabilities. The current focus is cafes and restaurants; do not let that narrow names or designs.

Our ledger is a management ledger; the customer's accountant keeps the statutory books. This shapes many decisions throughout the codebase.

---

## Two working speeds

Not all code carries the same risk, so not all of it gets the same process.

**Strict** - everything in "Session kickoff" and "Before writing code" applies in full: prose first, a written proposal, approval, integration tests against a real database, an ADR for structural choices. This covers:

- `@bi/financial`, `@bi/core`, the shared database code, auth and tenant isolation
- money arithmetic, tax calculation, receipt numbering, fiscalization
- every migration in every module (RLS, `tenant_id`, grants and constraints are never light)

**Light** - for web screens, simple module data with no money or tax in it (articles, categories, tables, floor areas, presets), and seed or demo data:

- The proposal can be a few lines: what will be built and which files. Approval is still required before code.
- Tests cover the behaviour that matters - the main path and the failures a user can actually hit - not every variant.
- No ADR, backlog entry or session report for choices that are cheap to reverse.
- Docs are updated when a module's behaviour changes, not per commit.

The architecture rules below and "What not to do" apply at both speeds. When it is unclear which speed applies, it is strict.

---

## Session kickoff

Before writing any code, in this order:

1. Read the user's request carefully. Identify the narrowest possible slice.
2. If the request is ambiguous, ask before proposing. If it's clear, propose.
3. Propose: list the files you'll create or modify, the approach, and explicit questions about anything uncertain. **Do not write code in the proposal.**
4. Wait for explicit approval of the plan.
5. Implement only what was approved.
6. After implementing: run `pnpm typecheck` and `pnpm lint` at the relevant scope before declaring done.

If you notice something wrong with the repo during a session that isn't part of the task - broken tests, type errors elsewhere, outdated docs - mention it but don't fix it unsolicited. Scope creep is the single biggest risk when working with an AI coder.

---

## Architecture rules (non-negotiable)

These are load-bearing. Violating them creates cascading problems.

**Modular monolith, one deployable process.** Single Node process (`apps/api`) that hosts all modules. Not microservices. Don't suggest splitting into services. See ADR 0001.

**Module boundaries are enforced by packages.**
- Each module is a pnpm workspace package under `packages/`.
- A module's public API lives in a separate `*-api` package (types and interfaces only, no implementation).
- Other modules import only from `*-api` packages, never from the implementation.
- The composition root (`apps/api/src/main.ts`) is the only place that wires concrete implementations to public interfaces.
- A module that needs something from another module calls a type from that module's `*-api` package, passing its own open tenant transaction, and receives the implementation as a `deps` argument from the composition root. `LegalEntityLookup` (`@bi/financial-api`, used by `createBusinessUnit` in `@bi/org`) is the reference example.
- A module's integration tests may depend on another module's implementation package as a `devDependency`, to wire it the way the composition root does. Its production code may not.

**Operational features are capability modules, switched per business unit.** See ADR 0018.
- A module is named for what a business unit can do (`catalog`, `till`, `table-service`), never for a type of business. A type of business is a preset: data, not code.
- `financial` and `org` are always on; every operational capability is switchable per business unit, and the API enforces the switch.
- No module writes another module's tables. Foreign keys may point from a module to a module it declares as a dependency, never the other way.
- Every ledger leg posted on behalf of a business unit carries the tag `org.unit_id`.

**Financial core is the canonical ledger.**
- Other modules read ledger data via the financial module's public API.
- Other modules subscribe to financial events via the event bus.
- Other modules **never write financial data directly**. All financial posting goes through the financial module's posting service, reached as `LedgerPosting` from `@bi/financial-api`. No exceptions.
- The till posts every receipt when it is issued, by calling the posting service inside the same database transaction that stores the receipt (ADR 0017).

**Double-entry bookkeeping is the law.**
- Every Transaction has ≥2 TransactionLegs.
- Sum of debits equals sum of credits per currency per Transaction.
- Posted Transactions are immutable. Corrections are made by posting a reversing Transaction plus a new correct one. Never edit a posted Transaction.
- Invoices and Transactions are distinct entities with distinct lifecycles. Don't merge them. See `docs/domain-model.md`.

**Every tenant-scoped table has RLS.**
- Column: `tenant_id uuid not null`.
- Policy: `tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid` (both the two-argument form and the `nullif` are required — see "Required RLS" below).
- Composite indexes lead with `tenant_id`.
- Application queries run through the user-mode DB connection (respects RLS).
- System queries use the service-role connection (bypasses RLS) but must filter by `tenant_id` explicitly. See ADR 0004.

**All business tables live in the `app` schema.**
- Never use `public`, `auth`, `storage`, `realtime`, or `extensions` - those are Supabase's.
- Drizzle: use `appSchema.table(...)` not `pgTable(...)`. See ADR 0006.

**Every external record is preserved as a SourceRecord.**
- This is the rule for connected mode: data that arrives from a system we do not run.
- Adapters write `SourceRecord` first, then normalize.
- Raw payload is stored verbatim, never discarded.
- `(source_system, external_id)` is a unique key for idempotency.
- See ADR 0008.

---

## Coding standards

### TypeScript

- Strict mode with additional flags: `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `useUnknownInCatchVariables`. See `tsconfig.base.json`.
- `exactOptionalPropertyTypes` specifically: an optional field `foo?: string` cannot be assigned `undefined`. Either omit the key or build the object with a value. This surfaces constantly; be mindful.
- No `any`. No non-null assertions (`!`). Use type guards, `??`, or explicit branching.
- `unknown` for unknown data; narrow it with type guards before use.
- Prefer `type` over `interface` for data shapes; use `interface` only when extension is desired.
- Branded types for IDs where practical: `type LegalEntityId = string & { __brand: 'LegalEntityId' }`. Prevents accidentally passing a PartyId where a LegalEntityId is expected.

### File structure within a module

```
packages/<module>/src/
├── domain/              entities, value objects, domain errors
├── application/         use cases / services; orchestrates domain + infrastructure
│   └── queries/         read-only query services (separate from commands)
├── infrastructure/      external concerns
│   ├── db/
│   │   ├── schema.ts           Drizzle schema root (re-exports)
│   │   ├── tables/             one file per entity's table
│   │   ├── migrations/         SQL files; never edit after commit
│   │   └── repositories/       data access per aggregate
│   ├── adapters/        external system adapters
│   └── events/          outbox + event bus implementation
├── api/                 things that go in the *-api package (for re-export)
├── events/              event contracts (names, payload types)
└── module.ts            ModuleDefinition export for registration
```

Don't invent alternative structures. If something genuinely doesn't fit, ask before creating a new top-level folder.

The shared database code lives in `@bi/db` (ADR 0018): the client factories, `withTenantTx` / `withExplicitTenant`, `appSchema`, `brandedIdColumn`, `runAllMigrations`, and the `tenants` / `user_tenant_access` table definitions. Import those from `@bi/db` and nowhere else. A module's own `infrastructure/db/` holds only its tables, branded-ID column types, migrations, its `ModuleMigrations` export and repositories.

### Naming

- Files: `kebab-case.ts`.
- One primary export per file. Auxiliary types that belong to that export live in the same file.
- Entities: singular (`party.ts`, not `parties.ts`).
- Services/use cases: verb-noun (`post-transaction.ts`, `reverse-transaction.ts`).
- Tests: colocated as `<name>.test.ts` next to the file they test.

### Foundational types

A small set of types in `@bi/core` is foundational. Every other module imports them. They must exist before domain entities are written.

- **`Money`** - integer minor units plus currency. All arithmetic on monetary values goes through it. See "Monetary amounts" below.
- **`Result<T, E>`** - discriminated union for expected failures. `ok(value)` and `err(error)` constructors. See "Errors" below.
- **`Currency`** - string literal union of supported ISO 4217 codes (currently `'EUR' | 'USD' | 'HRK' | 'GBP' | 'CHF'`). DB representation is `text` with a CHECK constraint. Adding a currency requires a migration to update the CHECK and a domain decision (FX handling).
- **`Oib`** - branded type for Croatian tax IDs. Construction is via `parseOib(input)` which validates the MOD 11,10 checksum. Once typed as `Oib`, no further validation is needed.

Pattern for branded types and parsers: parsers return `Result<BrandedType, ValidationError>`. Once the value carries the branded type, downstream code trusts it. Don't re-validate. Don't accept raw strings where a branded type is expected.

When you need a new identifier type that has its own validation rules (IBAN, EU VAT IDs, etc.), follow the same pattern: branded type, parser returning `Result`, no implicit string coercion.

Parser strictness depends on input source. Parsers for closed enumerations we control end-to-end (e.g., `Currency`, future `LegalEntityType` enums) are strict — they reject anything non-canonical. Input comes from our schema definitions, DB CHECK constraints, and adapter outputs we own; lenient parsing would paper over upstream bugs that should fail loudly at the boundary.

Parsers for human-mediated identifiers (e.g., `Oib`, future `Iban`, future `VatId`) are lenient with documented normalization — they strip whitespace, common separators, and country prefixes where convention treats them as optional. Input crosses many system boundaries and passes through human hands in upstream ERP and POS systems; forcing every adapter to reimplement strip-and-normalize logic is unnecessary friction.

The normalization a lenient parser performs must be documented in its JSDoc and exhaustively tested. The strict-vs-lenient choice is documented per parser, not assumed.

Internal entity IDs are branded types living in `@bi/core/values/<entity>-id.ts`. Three constructors exist per ID: `parse<Entity>Id` for external boundaries, the Drizzle custom column type for DB reads (no helper call needed), and `unsafe<Entity>Id` for the rare escape hatch (raw SQL, test fabrication). The `unsafe` prefix is deliberate friction — any use of it warrants code-review scrutiny. See ADR 0012.

All entity IDs are generated by Postgres via `gen_random_uuid()` as a column default. Application code does not generate UUIDs. Migrations for entity tables include `default gen_random_uuid()` on the `id` column as a universal convention.

DB CHECK constraints that mirror TypeScript constants (currency codes, status enums, type discriminators) carry a comment block documenting the migration coupling. The comment names the paired TS file and the steps required when expanding the constant. See ADR 0012.

Closed-enum string columns (`default_currency`, status enums, type discriminators) use Drizzle's standard `text()` type, not a custom column type. The DB CHECK constraint enforces the closed set at the DB layer; the row → domain mapper calls the corresponding `parse*` function and treats parse failure as an infrastructure invariant violation (throw, not Result). Branded-ID columns get `customType` because every primary key needs the brand and the cost amortizes across hundreds of FK columns; closed-enum strings don't have the same volume or semantic distinction.

Update operations follow ADR 0013. Each entity exposes an `Updatable<Entity>Fields` type listing exactly the mutable fields; service signatures take `Partial<Updatable<Entity>Fields>` and the type system enforces immutability of everything else. Lifecycle transitions (deactivate, reactivate) are separate operations from field updates, with idempotent semantics. jsonb fields replace, not merge — callers wanting partial change to a jsonb field read-modify-write the full new value.

### Monetary amounts

- Once the `Money` value object exists in `@bi/core`, use it exclusively. Never raw `number`.
- Stored as integer minor units internally (bigint in the DB).
- Every amount has an explicit currency.
- **Do not perform monetary arithmetic with plain numbers.** If `Money` isn't ready yet, stop and raise the gap rather than improvising.

### Errors

- `Result<T, E>` pattern for expected failures (validation errors, business rule violations, not-found).
- Throw for genuinely unexpected bugs (programmer errors, invariant violations).
- Errors carried in `Result` are tagged plain objects: `{ kind: 'InvalidCurrency'; input: string }`. Multi-variant errors are discriminated unions of single-variant objects, not one type with optional fields. See ADR 0011.
- Errors do not extend a shared base class. There is no `BiError`. Class identity is brittle across serialization, worker boundaries, and module duplication; the `kind` discriminator is sufficient.
- `Error` subclasses are still used for thrown programmer-error types (e.g., `MissingTenantContextError` from `@bi/core/runtime`), where the stack trace is the point.
- Never `throw new Error('something')` when a typed domain error in a `Result` would convey intent.

### The web app and the till app are the exception

`apps/web` keeps the tools and the style its screens were built with (ADR 0021): TypeScript 7, Vitest 5, oxlint, no semicolons, long lines. Biome skips the folder, and the TypeScript and naming rules of this section are for `packages/` and `apps/api`. In `apps/web`, follow the code around you and `apps/web/oxlint.config.ts`, which also enforces which layer may import which. Read `apps/web/README.md` before changing anything there.

`apps/till` uses the same tools and style, because it compiles files of `apps/web` (the design system, the request helper, sign-in) where they are. Biome skips it too. Its `oxlint.config.ts` refuses every import from `apps/web` but those. Read `apps/till/README.md` before changing anything there. **The "no floats for money" rule holds in both apps**: amounts are whole minor units, and formatting is the only place a decimal point appears.

### Logging

- Never `console.log`. Use `console.info`/`console.warn`/`console.error` only in CLI scripts (migrate, seed).
- In the API, use the Fastify pino logger accessible as `request.log` or `app.log`.
- Log structured data: `log.info({ invoiceId, tenantId }, 'Invoice issued')`, not `log.info('Invoice ' + id + ' issued')`.
- Never log JWTs, passwords, service-role keys, raw payloads that may contain PII.

### Tests

- Vitest. Colocated.
- Every service operation has at least one happy-path test and one failure-path test.
- Invariants are tested (e.g., "posting an unbalanced transaction fails").
- Prefer one thorough test over five shallow ones. Coverage is a side effect, not a goal.
- Don't mock the database. Use a real local Postgres (via Supabase CLI). DB tests verify real SQL behavior.
- Test RLS isolation for every tenant-scoped table: insert as tenant A, query as tenant B, assert empty. This is security-critical.

---

## Before writing code

Always, in order:

1. **Read the relevant docs.** For domain changes, read `docs/domain-model.md`. For architectural questions, check `docs/adr/`. For coding patterns, reread this file.
2. **Propose the approach.** List files to create/modify. Describe the approach in prose. Identify uncertainties as explicit questions.
3. **Wait for approval.** Do not start coding until the human approves the plan.
4. **For domain changes, update `docs/domain-model.md` first.** The prose model leads; code follows.
5. **For structural decisions, propose an ADR** via a new `docs/adr/NNNN-<slug>.md` file. Don't make architectural decisions implicitly in code.

---

## Database and migrations

- Drizzle owns migrations for the `app` schema. Supabase CLI handles `auth`, `storage`, etc. See ADR 0005.
- **Migrations are per module** (ADR 0018). Each module that owns tables has its own migrations folder and its own journal table, `app.__drizzle_migrations_<key>` (from `journalTableFor(key)` in `@bi/db`), and exports a `ModuleMigrations`. `apps/api/src/migrate.ts` lists the modules in dependency order, and `pnpm db:migrate` applies them through `runAllMigrations`. `financial` keeps the historical journal name `app.__drizzle_migrations`; its folder also creates the `app` schema and the control-plane tables, so it is always first.
- **Never point two modules at one journal table.** Drizzle applies only migrations newer than the latest row in the journal it is given, so the module with the older timestamp would be skipped without an error. `runAllMigrations` rejects a shared journal table before running anything.
- Generate migrations: `pnpm db:generate` - produces SQL in `packages/financial/src/infrastructure/db/migrations/`.
- **Never commit a migration without reading the generated SQL.** Drizzle sometimes emits destructive operations that weren't intended.
- Once a migration is committed (merged to main), it's immutable. Corrections are forward-only via a new migration.
- Hand-written migrations (like `0000_initial.sql`) are allowed when Drizzle's auto-generation can't express the operation (e.g., creating the schema itself, installing extensions).
- **Workaround note (drizzle-kit auto-generation currently unusable):** drizzle-kit 0.28's loader fails to resolve NodeNext `.js` relative imports in our schema files, so `pnpm db:generate` does not work. Until this is resolved, migration SQL files **and** `meta/_journal.json` entries are hand-written. The journal format is minimal — see `node_modules/.pnpm/drizzle-orm@*/node_modules/drizzle-orm/migrator.js` (`readMigrationFiles`) for the runtime contract: each entry has `idx`, `version`, `when` (ms timestamp), `tag` (filename without `.sql`), and `breakpoints` fields; per-migration snapshots are not needed at runtime. When adding a migration, hand-write the SQL file and append a journal entry. This is a temporary workaround — when drizzle-kit is upgraded or the loader issue is fixed, switch back to `pnpm db:generate`.
- Every new table needs:
  - `tenant_id uuid not null` (if tenant-scoped)
  - `created_at`, `updated_at` (if it has any lifecycle)
  - Appropriate indexes, with `tenant_id` leading composite indexes
  - RLS policy enabling and at least one policy statement
- Every new table is classified as either tenant-scoped or control-plane (see ADR 0010):
  - Tenant-scoped tables carry `tenant_id uuid not null` and have an RLS policy `tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid`. This is the default for business entities.
  - Control-plane tables do not carry `tenant_id`. They model cross-tenant concerns (the tenants registry, user-to-tenant mappings, future billing or operator audit). RLS shape varies per table.
  - Every table in the `app` schema gets `ENABLE ROW LEVEL SECURITY`, regardless of whether it has policies. Absence of a policy means `app_user` sees nothing; only `app_service` (via BYPASSRLS) accesses such tables. Deny-by-default is the failure mode.
  - There is no third category. A table that "logically belongs to a tenant but happens not to have `tenant_id`" is a bug — pick one classification.

-**Environment loading**: `pnpm db:migrate` does not auto-load `.env`, and since the runner moved to `@bi/db` it needs the packages built first. Run `pnpm build`, then `set -a; source .env; set +a; pnpm db:migrate` (or wrap in `dotenv-cli`). This is a known workflow gotcha — fixing it cleanly requires deciding whether the migration runner should depend on `.env` at all.



- Foreign keys to Supabase-managed tables (like `auth.users`) are allowed for references but must survive the case where the FK target schema evolves. Prefer nullable FKs or application-level reference checks over strict FK constraints into Supabase schemas.

- **Deferrable FKs are reserved for bootstrap atomicity.** `DEFERRABLE INITIALLY DEFERRED` is used only for genuine chicken-and-egg cases like `legal_entities.base_party_id ↔ parties.legal_entity_id`. Hierarchical parent-child FKs (e.g., `party_tax_ids.party_id → parties.id`) stay as normal immediate-mode FKs and rely on insert/delete ordering. The asymmetry is intentional: deferrable-everywhere would obscure which relationships are actually bootstrap-coupled. When a child table has a not-deferrable FK, cleanup helpers must delete children before parents (see `packages/financial/test/helpers/test-tenants.ts` for the canonical ordering: `party_tax_ids` → `parties` → `legal_entities`, with `parties ↔ legal_entities` cleaned inside one transaction so the deferred FKs validate at COMMIT).

- **Seed idempotency: per-record by natural key, not per-session.** A seed that bails entirely if "anything exists" is brittle — partial-state recovery requires per-record checks. When a creation service has a per-entity duplicate-detection error (`PartyTaxIdAlreadyExists`, `LegalEntityOibAlreadyExists`), the seed treats it as a successful no-op outcome for that record and continues. The seed goes through the same services production HTTP traffic uses (`createLegalEntity`, `createParty`, etc.) under `runWithTenantContext({ ..., userId: SYSTEM_ACTOR_ID, ... })` so it exercises the same atomicity, validation, and tenant-context guarantees as runtime traffic.

---

## Supabase specifics

- **Two DB connections are not interchangeable:**
  - User mode: respects RLS. Used for requests on behalf of end users. Tenant context is set via `set_config('app.current_tenant_id', ...)` at the start of each transaction.
  - Service mode: bypasses RLS. Used for migrations, adapter ingestion, cross-tenant jobs. **Every service-mode query must filter by `tenant_id` explicitly** - no exceptions.
- **Never expose the service role key to any client-side code** - never in an artifact, never in an API response, never in logs.
  **Tenant context plumbing:**
    - HTTP middleware extracts the JWT → verifies via Supabase JWKS using `jose` (issuer and audience always checked) → loads the user's tenant access from `app.user_tenant_access` via service-mode → resolves a single tenant (single-access: automatic; multi-access with `x-tenant-id`: that tenant; multi-access without header: 400; no access or wrong tenant: 403).
    - Calls `runWithTenantContext(ctx, () => ...)` to set the AsyncLocalStorage frame. `TenantContext` carries `{ tenantId, userId, roles }`.
    - DB layer reads context inside `withTenantTx(...)` and issues both `set_config('app.current_tenant_id', $1, true)` and `set_config('app.current_user_id', $2, true)` at the start of each transaction. The `true` makes them transaction-scoped — critical because connections are pooled and pre-set values would leak between requests.
    - Handlers and services read the current context via `getCurrentTenantContext()`.
    - Service-mode operations (migrations, adapters, cross-tenant jobs) use `withExplicitTenant(tenantId, actorId, ...)` instead, taking both IDs as explicit parameters. For system-originated work where there is no human actor, `actorId` is `SYSTEM_ACTOR_ID` from `@bi/core/runtime`.
    - **Never set `app.current_tenant_id` or `app.current_user_id` outside one of these helpers.** Direct `set_config` calls bypass the safety contract.
  - **Never bypass tenant context** by hard-coding a tenant ID in production code paths. The dev-mode bypass in `auth.ts` is gated on both `NODE_ENV !== 'production'` and `BI_DEV_AUTH_BYPASS=1`, and must not reach non-dev environments.



---

## HTTP layer conventions

- **Public vs. authenticated routes use Fastify encapsulation, not plugin order.** The auth plugin uses `fastify-plugin` (`fp`) so its `onRequest` hook propagates correctly across plugin boundaries. As a side effect, `fp` bypasses Fastify's normal encapsulation: registering a route "before" the auth plugin does not exempt it from the hook. The pattern in `apps/api/src/main.ts` is:
  - Public routes (`/health`, future webhook receivers, public APIs) register at the outer Fastify instance scope.
  - The auth plugin registers in an inner encapsulation scope, alongside all authenticated routes (`/whoami`, future business endpoints).
- When adding a new route, the first question is "public or authenticated?" — and the answer determines which scope it goes in. Don't try to use plugin order alone.

- **Body validation is two-stage with Zod + domain parsers.** Zod (a dependency of `@bi/api`) validates request body shape — presence, types, basic string/object constraints. After Zod's `safeParse` succeeds, the domain parsers (`parseOib`, `parseCurrency`, future `parseIban`) lift validated strings into branded values. Don't fold those parsers into Zod via `.refine()` — doing so loses the structured `Result` errors they produce. Map each stage's failure to a distinct 400 shape so clients can tell "malformed body" from "invalid OIB"; see `apps/api/src/http/validation/legal-entities.ts` for the canonical example.

- **Route files of one module share constants through a file that imports none of them.** A plugin file that registers several route files must not also be where those files import their base path or context type from: the route files compute their paths when they load, and the cycle makes them read the constant before it exists. `tsc` does not catch it; the app fails at startup. See `apps/api/src/http/routes/catalog/context.ts`.

- **Read endpoints follow ADR 0014 conventions.** Cursor-based pagination with composite `(primary_sort_value, id)` tiebreaker (opaque base64url-encoded JSON cursors; default limit 50, max 200; forward-only in v1); ILIKE + `pg_trgm` search with min query length 2 (absent param applies no filter; present-but-too-short rejects with 400); AND'd tri-state boolean filters (`?flag=true|false|<absent>`); listings exclude inactive rows by default (`?includeInactive=true` opts in) and system-construct rows by default (`?includeSelf=true` for parties; entity-equivalent flags elsewhere). Repository read operations return `Promise<T | null>` for find-or-not-found and `Promise<T>` for total operations; infrastructure errors throw rather than being wrapped in `Result`. jsonb fields are parsed structurally on the read path; parse failures are programmer errors and throw.

- **Branded-string IDs use `z.string()` at the Zod stage; format validation happens in the corresponding `parse*` function.** Zod's `.uuid()` is RFC-strict and rejects sentinel-shaped UUIDs the codebase legitimately uses for system actors and test fixtures. The two-stage pattern preserves the structured `InvalidIdError` from the domain parser and keeps the same convention across path params, query params, and request body fields.

- **Write endpoints follow ADR 0013 conventions.** PATCH for partial updates over `Updatable<Entity>Fields` (compile-time enforcement of immutable fields); empty PATCH body is a no-op return-current-state for idempotency. POST `/<entity>/:id/deactivate` and `/reactivate` for lifecycle transitions, idempotent with optional `reason` appended to `metadata.lifecycle_history`. Domain errors map to: 400 validation, 404 not-found / cross-tenant RLS, 409 self-Party rejection / inactive-Party rejection / duplicate uniqueness. Sub-row write operations get dedicated services when they have unique semantics (validation, uniqueness, audit consequences) — e.g., `addPartyTaxId` / `removePartyTaxId` rather than folding tax_ids into `updateParty`.


---

## Working with events

- Event names are hierarchical: `<module>.<entity>.<past-tense-verb>` - e.g., `financial.invoice.issued`, `financial.payment.received`.
- Event payloads carry IDs and tags, not full entities. Subscribers query back for detail.
- Events are published via the outbox in the same transaction as the state change that caused them. Never publish outside a transaction.
- Subscribers must be idempotent (at-least-once delivery).
- Every event carries `tenant_id`. Subscribers filter by tenant when processing.
- Event schema changes are additive-only. Removing or repurposing fields requires a new event type.

---

## What not to do

### Architectural

- Don't suggest microservices or service extraction. Committed to modular monolith. See ADR 0001.
- Don't suggest NoSQL, alternative databases, or multi-database setups. One Postgres per environment.
- Don't suggest Prisma, TypeORM, or other ORMs. We use Drizzle.
- Don't suggest Express, Koa, NestJS. We use Fastify.
- Don't suggest Jest. We use Vitest.
- Don't suggest another frontend framework. The screens are a React + Vite app that arrives in `apps/web` piece by piece from a separate repository; the till is one separate tablet app. No other web apps. See ADRs 0019 and 0021.
- Don't create a module for a type of business ("cafe", "hospitality", "night club"). Modules are capabilities; a type of business is the `industry` field on a business unit plus a preset. See ADR 0018 and its amendment.

### Coding

- Don't write raw SQL strings when Drizzle can express the query. Use raw SQL only for operations Drizzle can't express (specific Postgres features, complex CTEs). When you do, quote schema-qualified names (`app.table_name`).
- Don't use floats for money. Ever.
- Don't use `Date.now()` or `new Date()` directly inside domain logic. Accept a clock as a parameter or use a shared clock abstraction (when it exists). This makes time-dependent code testable.
- Don't introduce global state. If something needs to be singleton-scoped, say so explicitly and initialize at the composition root.
- Don't use `process.env` deep in the code. Read env at the edges (composition root) and pass config down.
- Don't accept raw strings where a branded type exists. If a function takes an OIB, its parameter type is `Oib`, not `string`. Callers who have a raw string parse it via `parseOib(...)` first and handle the `Result`.
- Don't validate the same thing in multiple places. Validation happens at the boundary (parsers, adapter ingestion, request deserialization). Once data is past the boundary as a typed value, downstream code trusts the type.

### Process

- Don't write code without an approved plan.
- Don't create files the user didn't ask for. If a refactor seems worth it, propose it separately.
- Don't delete code you think is unused without confirming. It may be exported and used in a package you haven't read.
- Don't change dependencies without justifying the addition and checking it compiles cleanly.
- Don't bypass pre-commit hooks. If they fail, fix the underlying issue.
- Don't commit secrets. `.env` is gitignored; verify before adding any file that looks env-related.

---

## When you're uncertain

**Ask rather than guess.** The human would rather answer one clarifying question than review code that went the wrong direction.

Examples of good "I need clarification" moments:

- "This entity needs a reference to a Party - should it be nullable, or is it always required?"
- "The existing schema has `created_at` but not `updated_at` on this table. Should I add `updated_at` or does this entity not track updates?"
- "I'm about to add a `status` enum. Should I use Postgres's enum type, a CHECK constraint, or a text column with application-level validation?"
- "This test needs a real Postgres connection. Should I assume the local Supabase is running, or should I add setup/teardown?"

**Flag when a request contradicts a rule.** If the user asks for something that conflicts with an ADR or with this file, point it out explicitly. The human may have reasons to override - that's their call, but not yours.

---

## Commits

Conventional Commits with module scope:

- `feat(financial): add account hierarchy`
- `fix(core): handle money serialization for zero values`
- `docs(financial): update posting rules in domain-model.md`
- `chore(infra): bump supabase CLI to 1.227.0`
- `refactor(api): extract lifecycle endpoint helper`

**Allowed scopes:** `core`, `db`, `financial`, `financial-api`, `inventory`, `org`, `org-api`, `catalog`, `catalog-api`, `till`, `till-api`, `table-service`, `api`, `web`, `till-app`, `docs`, `infra`, `deps`, `release` (`till` is the module in `packages/till`; `till-app` is the tablet app in `apps/till`). A new module's scope is added to this list and to `commitlint.config.mjs` in the commit that creates its package.

**Allowed types:** `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `perf`, `style`, `revert`.

**Subject:** sentence case, imperative mood, no trailing period, ≤ 72 chars.

**Body (optional but encouraged):** explain why, not what. The diff shows what.

One conceptual change per commit. If you want to split a change, split into multiple commits.

---

## ADR quick reference

When a decision about one of these areas comes up, consult the ADR first:

| ADR | Topic |
|-----|-------|
| 0001 | Modular monolith over microservices |
| 0002 | Double-entry bookkeeping as the ledger model |
| 0003 | Supabase as managed platform |
| 0004 | Shared database with RLS for tenancy |
| 0005 | Drizzle-owned migrations |
| 0006 | Business tables in `app` schema |
| 0007 | Outbox-backed event bus |
| 0008 | SourceRecord preservation |
| 0009 | No deletes for tenant-scoped entities; use is_active |
| 0010 | Multi-tenant access control - roles, RLS, and tenant context |
| 0011 | Errors as tagged plain objects, not class hierarchies |
| 0012 | Schema-level patterns for entity creation and identity |
| 0013 | Update operation conventions |
| 0014 | Read-side conventions (pagination, search, filtering) |
| 0015 | Period uses status, not `is_active` |
| 0016 | Transaction number generation strategy |
| 0017 | Operational modules alongside connectors (native and connected modes) |
| 0018 | Capability modules, presets, and per-unit switches |
| 0019 | One web app for all module screens |
| 0020 | Tax rates in basis points; splitting a tax-inclusive price |
| 0021 | The frontend arrives piece by piece; the till is its own app |
| 0022 | Receipts of the till: numbering, tax, posting, fiscalization |

---

## Conventions for tenant-scoped entities

Most business entities follow a shared shape. Treat these as the default; deviate only with explicit justification.

### Required columns

- `id uuid primary key default gen_random_uuid()`
- `tenant_id uuid not null` (with FK to `app.tenants(id)`)
- `created_at timestamptz not null default now()`
- `updated_at timestamptz not null default now()` (with a trigger or application-level update)
- `is_active boolean not null default true` - see ADR 0009
- `deactivated_at timestamptz null` - set to now() when is_active flips to false, reset to null on reactivation. See ADR 0009.

### Required RLS

- `alter table <name> enable row level security;`
- A policy `tenant_isolation` filtering on `tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid`
- **Always use the two-argument form `current_setting(name, true)` in RLS policies.** The single-argument form throws `unrecognized configuration parameter` when the GUC is unset, and Postgres evaluates RLS USING clauses for every query against the table — making the policy reject any query outside a `withTenantTx` frame. The two-argument form returns NULL when unset, the policy correctly returns no rows, and `withTenantTx`-wrapped queries are unaffected. This matches ADR 0010's intent that "a user with no context sees nothing," not "a user with no context errors."
- **Always wrap it in `nullif(..., '')` before the `::uuid` cast.** The GUC is only NULL on a connection that has never set it. `withTenantTx` sets it transaction-locally, and once that transaction ends the GUC reads as the empty string on that connection, not NULL. `''::uuid` raises, so without `nullif` a query outside a tenant transaction fails on any pooled connection that has been used before, instead of returning no rows. Migration 0016 in `packages/financial` and 0001 in `packages/org` converted every existing policy; `apps/api/test/rls-policies.integration.test.ts` fails if any policy in the `app` schema casts a GUC without it.

### Required indexes

- The primary key (automatic)
- Any composite index that is used for queries leads with `tenant_id`. Example: `(tenant_id, oib)` for unique constraints, `(tenant_id, is_active)` for default-filtered list queries, `(tenant_id, created_at desc)` for chronological lists.

### Repository conventions

- All read methods filter `is_active = true` by default. A separately named method (`findIncludingInactive`, `listAll`) is required for queries that need to see deactivated rows.
- All operations go through `withTenantTx(...)` (user mode) or `withExplicitTenant(tenantId, ...)` (service mode). Never query without one of these wrappers.
- Repository methods accept and return domain types, not DB rows. The mapping happens inside the repository.
- List endpoints in *-api packages filter to is_active = true by default. Including inactive rows requires an explicit include_inactive=true query parameter, mapped to the repository's findIncludingInactive / listAll method.

### Uniqueness

- Cross-tenant uniqueness leaks existence between tenants. Default to `(tenant_id, ...)` for unique constraints unless there's a specific reason for global uniqueness.
- The single exception so far is `tenants.id` itself, which is globally unique by construction.

### Deletion

- No hard deletes. Set `is_active = false` instead. See ADR 0009.
- Genuine GDPR-style erasure is a separate, audited operation that doesn't go through normal CRUD.

---

## Current state (update as the codebase evolves)

**Foundational types in `@bi/core/values`:** implemented. Exports:
- `Result<T, E>` — discriminated union (`{ kind: 'ok'; value }` / `{ kind: 'err'; error }`). Free-function combinators only: `ok`, `err`, `isOk`, `isErr`, `map`, `mapErr`, `andThen`, `match`. No methods on Result objects, no static `Result.ok()`. Errors carried in `Err` are tagged plain objects per ADR 0011.
- `Currency` — closed enum `'EUR' | 'USD' | 'GBP' | 'CHF' | 'HRK'`, all exponent 2. `CURRENCY_EXPONENTS` is the single source of truth (`Currency = keyof typeof CURRENCY_EXPONENTS`). `parseCurrency` is strict (no case folding, no whitespace stripping; raw input on the error). `getMinorUnitExponent` indexes the table directly.
- `Money` — `{ readonly amount: bigint; readonly currency: Currency }`. Total operations: `money`, `negate`, `equals` (false across currencies, never errors), `isZero`, `isPositive`, `isNegative`, `toDebugString` (debug-only formatter — no locale, no symbol, no grouping; correct for any exponent including 0). Result-returning operations: `add`, `sub` (cross-currency → `CurrencyMismatchError`).
- `Oib` — branded Croatian tax ID `string & { readonly __brand: 'Oib' }`. `parseOib` is lenient with documented normalization (trim → strip internal whitespace → strip hyphens → strip leading `HR`/`hr` → MOD 11,10 checksum). Errors: `OibInvalidLength` (carries post-normalization length), `OibNonDigit`, `OibInvalidChecksum`. Each error variant carries the original raw input, not the normalized form.
- `BasisPoints` — branded `number`, the only representation of a tax rate (ADR 0020): a whole number from 0 to `BASIS_POINTS_MAX` (10000 = 100%), so 2500 is 25%. `parseBasisPoints` is strict (integer, in range; no conversion from percent). Fields that hold one end in `Bp`. No `unsafe` constructor.
- `splitTaxInclusive(gross, { vatRateBp, consumptionTaxRateBp })` — splits a price that includes tax into `{ net, vat, consumptionTax }` (ADR 0020). Each tax is its exact share (`gross × rate / (10000 + both rates)`) rounded half away from zero; `net` takes the remainder, so the parts always sum to the price. Total function, `bigint` arithmetic. A TaxClass can be passed as the rates.
- `multiply(money, factor)` (added 2026-12-08) — a price times a whole quantity. `factor` is a `bigint`, so nothing is rounded; it may be zero or negative. There is deliberately no multiplication by a rate or fraction: each of those needs its own rounding rule and gets its own function.
- `TimeZone` and `parseTimeZone` (2026-12-08) — a branded IANA name. Strict: `UTC` or the shape `Area/Location`, known to the runtime, and not a mis-cased spelling of the runtime's own name. Offsets (`+01:00`) and abbreviations (`CET`) are refused. Both names of an aliased zone pass (`Asia/Kolkata`, `Asia/Calcutta`), so time zones are never compared with each other, only used.
- `businessDateOf(moment, timeZone, dayStartHour)` and `localCalendarDateOf(moment, timeZone)` in `@bi/core/utils` (2026-12-08) — a moment's business day and its local calendar date, each as a `Date` at UTC midnight. Pure: the moment is an argument. The business day is the local date, or the day before when the local hour is earlier than the start hour. Daylight saving comes from the zone.
- `isValidUuid` is exported (2026-12-08) for code that must check an id without knowing its type; `StaffSessionId` joined the branded ids.
- `BusinessPremisesCode` and `CashRegisterCode` — the second and third part of a Croatian receipt number (`1234/POSL1/2`), formats per NN 153/2025, Privitak 1. `parseBusinessPremisesCode`: 1-20 characters from `0-9a-zA-Z`, letter case kept. `parseCashRegisterCode`: digits, no leading zero, 1-20 digits, kept as a string; a bare `0` is refused. Both parsers only trim surrounding whitespace and never correct anything else.

**Auth and tenant infrastructure:**
- **`app_user` and `app_service` Postgres roles:** created out-of-band by `scripts/bootstrap-roles.sql`. Run after every `pnpm supabase db reset` (which wipes them) and on first install. The companion `scripts/bootstrap-extensions.sql` (installs `pg_trgm`) follows the same lifecycle. Both are idempotent. Backlog covers folding them into the reset chain so this is automatic. `app_user` honors RLS; `app_service` has BYPASSRLS. See ADR 0010.
- **`app.tenants` table:** implemented. Control-plane (no `tenant_id`); RLS enabled with no policy (deny-by-default — only `app_service` reads).
- **`app.user_tenant_access` table:** implemented. Control-plane; RLS enabled with the forward-looking policy `user_id = nullif(current_setting('app.current_user_id', true), '')::uuid`. Carries `is_active` per ADR 0009.
- **Tenant-context runtime in `@bi/core/runtime`:** implemented. Exports:
  - `TenantContext` — `{ tenantId, userId, roles: readonly string[] }`
  - `runWithTenantContext(ctx, fn)` — sets context for the duration of `fn`
  - `getCurrentTenantContext()` — reads the active context; throws if none
  - `tryGetCurrentTenantContext()` — reads or returns `undefined`
  - `MissingTenantContextError` — typed error thrown by `getCurrentTenantContext`
  - `SYSTEM_ACTOR_ID` — sentinel UUID for system-originated work
  - `isSystemActor(userId)` — checks against the sentinel
- **Shared database package `@bi/db`:** implemented (extracted from `@bi/financial` on 2026-12-04, ADR 0018). Exports `getUserModeDb`, `getServiceModeDb`, `Database`, `withTenantTx`, `withExplicitTenant`, `TenantTx`, `appSchema`, `brandedIdColumn`, `runAllMigrations`, `journalTableFor`, `ModuleMigrations`, `tenants`, `userTenantAccess`. `@bi/financial` no longer re-exports any of them.
- **Module registry:** implemented (2026-12-04, ADR 0018). `createModuleRegistry` in `@bi/core/runtime` validates `ModuleDefinition`s (key, `alwaysOn`, `dependsOn`) and gives the dependency order; it throws `InvalidModuleRegistryError` on a malformed or duplicate key, an unknown or self dependency, an always-on module depending on a switchable one, or a cycle. Each module exports its definition from `src/module.ts`. `apps/api/src/modules.ts` is the one place that lists every module and its migrations; importing it validates the registry, so an inconsistent set of modules stops the process from booting. `ModuleDefinition` carries identity only; routes stay in `apps/api` (see the clarification in ADR 0018).
- **Per-module migrations:** implemented (2026-12-04, ADR 0018). `runAllMigrations` applies a list of `ModuleMigrations` in the order given, one journal table per module. `@bi/financial` exports `financialMigrations` (SQL files and the journal `app.__drizzle_migrations` stay in `packages/financial`). The CLI is `apps/api/src/migrate.ts`. `packages/db/test/run-all-migrations.integration.test.ts` proves the mechanism on a scratch database with fixture modules whose timestamps are deliberately out of order. `org` is the first real second module; its journal is `app.__drizzle_migrations_org`.
- **DB clients (`getUserModeDb` / `getServiceModeDb` from `@bi/db`):** implemented. service-mode is consumed by the auth middleware (cross-tenant `user_tenant_access` lookup); user-mode is wired at the composition root and consumed by request handlers via `withTenantTx`.
- **Real auth middleware (`apps/api/src/http/middleware/auth.ts`):** implemented. Callback-style `onRequest` hook that verifies the `Authorization: Bearer <jwt>` header via `jose` (HS256 with `SUPABASE_JWT_SECRET`, or JWKS at `${SUPABASE_URL}/auth/v1/.well-known/jwks.json` when the secret is unset; the local Supabase stack signs with ES256, so locally the secret stays unset), looks up the user's active access rows in `app.user_tenant_access`, resolves the tenant per the four-way matrix from ADR 0010 (zero rows → 403; single row → auto; multi + valid `x-tenant-id` → matched; multi + missing/wrong header → 400 with `available_tenant_ids` / 403), and wraps the rest of the request in `runWithTenantContext`. Dev-mode bypass gated on `NODE_ENV !== 'production' && BI_DEV_AUTH_BYPASS === '1'`; the composition root refuses to boot when both gates would be misconfigured (`NODE_ENV=production && BI_DEV_AUTH_BYPASS=1`). The plugin uses `fastify-plugin` so its hook applies to the parent encapsulation scope; public routes (`/health`) are siblings of that scope and never see the hook.
- **`withTenantTx` helper:** implemented at `packages/db/src/with-tenant-tx.ts`. Reads the active TenantContext, opens a Drizzle transaction, sets BOTH `app.current_tenant_id` and `app.current_user_id` via `set_config(..., true)`, runs the callback. Exported from `@bi/db`.
- **`withExplicitTenant` helper:** implemented at the same path. Takes `tenantId` and `actorId` as explicit parameters (use `SYSTEM_ACTOR_ID` for system-originated work). Direct `set_config` calls outside these helpers are forbidden.
- **`/health` and `/whoami` routes:** wired in `apps/api`. `/health` is unauthenticated by virtue of being registered at the outer scope, before the auth-encapsulated inner scope. `/whoami` reads `getCurrentTenantContext()` and returns `{ tenantId, userId, roles }`; useful for manual verification and as an integration-test target.
- **JWT verifier (`apps/api/src/http/auth/verify-jwt.ts`):** implemented. `createJwtVerifier({ supabaseUrl, jwtSecret? })` returns a function that resolves a verified payload (with `sub`) or a generic `InvalidJwtError`; specific failure causes are debug-logged but never returned in the HTTP response.
- **Integration tests (`apps/api/test/auth-and-tenant.integration.test.ts`):** implemented. Boots Fastify via `buildApp` (the same factory production uses); signs HS256 JWTs with a test-only secret decoupled from local Supabase config; covers the auth boundary, every branch of tenant resolution, cross-tenant RLS isolation against a runtime-DDL fixture table (`app._test_tenant_scoped`, created/dropped per suite), and `withExplicitTenant` + `SYSTEM_ACTOR_ID`.

**Domain entities:**
- **`LegalEntity` (with self-Party):** implemented. Migration 0004 ships both `app.legal_entities` and `app.parties` with bidirectional `DEFERRABLE INITIALLY DEFERRED` FKs. Domain types in `@bi/financial/domain/{legal-entity,party}.ts`. Branded IDs (`LegalEntityId`, `PartyId`) in `@bi/core/values`; Drizzle column type bridges in `@bi/financial/infrastructure/db/branded-ids.ts`. Repositories: `insertLegalEntityWithGeneratedBasePartyId`, `findLegalEntityById`, `findLegalEntityByOib`, `listActiveLegalEntities`, `insertParty`, `findPartyById`. Service: `createLegalEntity` is the sole sanctioned entry point — performs the LE + self-Party bootstrap atomically and translates unique-constraint violations to `Result` errors. Session 1.1 is create-only; update/deactivate land when there's a real consumer. Integration tests cover RLS isolation, per-tenant OIB uniqueness, and bootstrap atomicity.
- **Party (full CRUD):** implemented in sessions 1.2a (foundation), 1.2b (read side), 1.2c (write side).
  - Domain types in `@bi/financial/domain/{party,party-tax-id,address,contact,bank-account-info}.ts`. `UpdatablePartyFields` and `LifecycleHistoryEntry` exposed as part of the public domain surface per ADR 0013.
  - Repository methods: `insertParty` (bootstrap, caller-supplied id), `insertNonSelfParty` (runtime, DB-generated id), `insertPartyTaxId`, `findPartyById`, `findPartyByOib`, `findPartyTaxIdById`, `listParties`, `updatePartyFields`, `replacePartyMetadata`, `deactivatePartyRow`, `reactivatePartyRow`, `deletePartyTaxId`, `buildMetadataWithLifecycleEntry`, `isPartyTaxIdOibUniqueViolation`.
  - Services (sole sanctioned entry points): `createParty`, `updateParty`, `deactivateParty`, `reactivateParty`, `addPartyTaxId`, `removePartyTaxId`. All Result-returning; tagged plain-object errors per ADR 0011.
  - HTTP endpoints: `GET /v1/parties`, `GET /v1/parties/:id`, `POST /v1/parties`, `PATCH /v1/parties/:id`, `POST /v1/parties/:id/{deactivate,reactivate}`, `POST /v1/parties/:id/tax-ids`, `DELETE /v1/parties/:id/tax-ids/:taxIdId`. 200/201/204/400/404/409 mapping; two-stage Zod-then-domain-parser validation throughout.
  - Asymmetric inactive-Party rule: `addPartyTaxId` rejects (CannotAddTaxIdToInactiveParty), `removePartyTaxId` allows (corrections to past mistakes are always permitted). Documented in `@bi/financial/services/remove-party-tax-id.ts` JSDoc.
  - Update workaround for inactive Parties: reactivate → update → deactivate. Documented on `CannotUpdateInactiveParty` JSDoc in `update-party.ts`.
- **Account (full CRUD + tree queries + Kontni plan import):** implemented in Sessions 1.3a (foundation) and 1.3b (tree queries, lifecycle, importer). Migration 0007 ships `app.accounts` with hierarchy via nullable self-FK on `parent_id` (immediate-mode; not deferrable). Same-LegalEntity invariant on `parent_id` is enforced by a composite FK `(parent_id, legal_entity_id) → (id, legal_entity_id)` backed by a `UNIQUE (id, legal_entity_id)` index — sufficient on its own, no separate single-column FK. Four CHECKs with ADR-0012 migration-coupling comments: `account_type` (closed enum), `normal_balance` (closed enum), the cross-field `accounts_type_balance_coupling_check` (asset/expense=debit; liability/equity/revenue=credit), and `currency` (nullable, mirrors `@bi/core` CURRENCY_EXPONENTS). Migration 0009 (1.3b) adds `metadata jsonb` for `lifecycle_history` storage. `AccountId` branded type in `@bi/core/values`; `accountIdColumn` Drizzle bridge.
  - Domain: `Account`, `AccountType`, `NormalBalance`, `parseAccountType`, `parseNormalBalance`, `normalBalanceFor` (single-source-of-truth for the type/balance partition at the application layer; matched by the DB CHECK).
  - Repository: `insertAccount`, `findAccountById`, `findAccountByCode`, `listAccounts` (cursor pagination on `(code, id)`, tri-state filters incl. asymmetric `parentId: undefined | null | AccountId`, ILIKE search on code-prefix OR name-substring without a pg_trgm index — backlog covers the upgrade if needed), `isAccountCodeUniqueViolation`.
  - Service: `createAccount` is the sole sanctioned creation path. Derives `normalBalance` from `accountType` so callers can't pass it (compile-time enforcement; CreateAccountInput omits the field). Pre-checks parent LE exists/active and parent Account same-LE; cross-LE parent rejected at both layers. Inactive parents accepted (deactivation doesn't break hierarchy).
  - HTTP: `GET /v1/accounts`, `GET /v1/accounts/:id`, `POST /v1/accounts`. POST body uses `.strict()` so `normalBalance` in the body is rejected. `parentId` query-param tri-state uses the magic literal `'null'` for top-level only.
  - Shared helpers extracted in 1.3a: `escapeIlikePattern` moved to `@bi/financial/infrastructure/repositories/search-helpers.ts` (party-repository now imports it); `parseCurrencyFromDb` moved to `@bi/financial/domain/currency.ts` (legal-entity-repository and party-mappers now import it). Extracted in 1.3b: `LifecycleHistoryEntry` and `buildMetadataWithLifecycleEntry` moved to `@bi/financial/domain/lifecycle-history.ts` (Party and Account both import from there; Party's domain re-exports the type for backward compat).
  - Seed extension: a 12-entry skeleton of the Croatian Kontni plan (4 top-level rollups + 8 postable sub-accounts) seeded via `createAccount` under `runWithTenantContext`. Per-record idempotency via `findAccountByCode` + `AccountCodeAlreadyExists` no-op.
  - Tree queries (Session 1.3b): `getAccountDescendants`, `getAccountAncestors`, `getAccountRootPath`, `getAccountSubtree` via raw-SQL recursive CTEs (Drizzle 0.36 has no native `WITH RECURSIVE` builder). Recursion bound at `depth < 1000` defense-in-depth even though the schema can't represent cycles. RLS applies inside CTE iterations; cross-tenant rows are invisible. `rawRowToAccount` maps the raw postgres-js result rows (snake_case keys, timestamptz as wire-format strings since the column-type bridge doesn't run on raw execute) to the typed Account shape, applying `unsafe<Entity>Id` brands per ADR 0012's raw-SQL bypass exception.
  - Update / lifecycle (Session 1.3b): `UpdatableAccountFields` is `{ name, description, metadata }`. Notably absent: `code`, `parentId`, `accountType`/`normalBalance`, `isPostable`, `currency` — each has cross-field or historical-posting implications that warrant dedicated future operations (`renameAccount`, `reparentAccount`, `changeAccountCurrency` — all in backlog). Services `updateAccount`, `deactivateAccount`, `reactivateAccount` mirror the Party patterns directly. Cascade-not-applied on deactivate: deactivating a parent does NOT auto-deactivate children; tested explicitly at both service and HTTP levels. `deactivateAccountTree` (cascading variant) is in the backlog.
  - HTTP write endpoints (Session 1.3b): `PATCH /v1/accounts/:id`, `POST /v1/accounts/:id/{deactivate,reactivate}`, `POST /v1/accounts/import`. Tree read endpoints `GET /v1/accounts/:id/{descendants,ancestors,subtree}` deliberately skip ADR 0014's pagination convention (tree results are bounded by structure, not user filtering); pagination addition is backlogged for trees > ~1000 nodes.
  - Croatian Kontni plan importer (Session 1.3b): `importKontniPlan` service with pre-validation (duplicate codes, missing parents, invalid types, cycles via DFS topological sort) and atomic transactional import (single-tx all-or-nothing on first run; idempotent skip on rerun). 42-account curated subset shipped in `packages/financial/src/seed-data/kontni-plan.json`; full Croatian standard chart is backlogged. Seed extended to use the importer; replaces the 12-account skeleton from 1.3a.
- **BankAccount (full CRUD):** implemented in Session 1.4. Distinct from `BankAccountInfo` (counterparty info on Party); `BankAccount` represents *our own* accounts where money sits. Migrations 0010 (`parties_id_legal_entity_unique` backfill) and 0011 ship `app.bank_accounts` with composite FKs `(legal_entity_id, party_id) → parties` and `(legal_entity_id, linked_account_id) → accounts MATCH SIMPLE`, unconditional `(tenant_id, iban)` unique, currency CHECK paired with `@bi/core` per ADR 0012, trigram search GIN on `(iban, bank_name)`, and the standard tenant-scoped RLS policy + grants (no DELETE per ADR 0009). `opening_balance` is `bigint` minor units with negatives allowed (overdraft accounts); `adapter_config` is plain jsonb (encryption-at-rest backlogged); `metadata` jsonb hosts `lifecycle_history`.
  - `Iban` branded value type in `@bi/core/values/iban.ts` — lenient parser modeled exactly on `parseOib` (trim → strip whitespace → strip hyphens → uppercase). Structural validation: country prefix shape, length 15–34, ISO 7064 MOD-97 via BigInt. No per-country length lookup; no `unsafeIban` (the `unsafe<X>` pattern stays branded-ID-only).
  - `BankAccountId` branded ID in `@bi/core/values/bank-account-id.ts`. `bankAccountIdColumn` Drizzle bridge in `branded-ids.ts`. Domain type `BankAccount` and `UpdatableBankAccountFields` in `@bi/financial/domain/bank-account.ts`; row→domain mapper `rowToBankAccount` parses `iban` and `currency` from text, throws on parse failure (DB CHECK invariant).
  - Repository: `insertBankAccount`, `findBankAccountById`, `findBankAccountByIban`, `listBankAccounts` (cursor pagination on `(iban, id)`, ILIKE search on iban-prefix OR bank-name-substring backed by `bank_accounts_search_trgm`, filter by `legalEntityId` / `currency` / `includeInactive`), `updateBankAccountFields`, `replaceBankAccountMetadata`, `deactivateBankAccountRow`, `reactivateBankAccountRow`. PG-error translators: `isBankAccountIbanUniqueViolation`, `isBankAccountPartyInLegalEntityFkViolation`, `isBankAccountLinkedAccountInLegalEntityFkViolation` — discriminate by `code` + named `constraint_name` from migration 0011.
  - Services (sole sanctioned entry points): `createBankAccount`, `updateBankAccount`, `deactivateBankAccount`, `reactivateBankAccount`. `createBankAccount` pre-checks LE/Party/linked Account existence and same-LE membership, plus currency coupling (skipped when the linked Account's currency is `null`). `updateBankAccount` allows `linkedAccountId` transitions `null → set` (with currency-coupling re-check) and `set → null` (unlinking); rejects `set → different non-null` with `LinkedAccountAlreadySet` — true rebinds route through future `relinkBankAccount`. `partyId`, `iban`, `currency`, `openingBalance`, `legalEntityId` are create-only on the domain type; future ops `transferBankAccountOwnership`, `changeBankAccountCurrency` are backlogged.
  - HTTP: `GET /v1/bank-accounts`, `GET /v1/bank-accounts/:id`, `POST /v1/bank-accounts`, `PATCH /v1/bank-accounts/:id`, `POST /v1/bank-accounts/:id/{deactivate,reactivate}` (the lifecycle pair via the new shared helper). IBAN canonicalizes on the way in (uppercase, no spaces) so the serialized representation is always canonical. `openingBalance` serializes as a JSON number via `bigintToSafeNumber` (apps/api/src/http/serialize/bigint.ts) — first HTTP-layer bigint serializer; throws on overflow rather than silently truncating; Phase 2 Transaction amounts will reuse it.
  - **Lifecycle endpoint helper extracted in commit 0 of 1.4:** `apps/api/src/http/lib/lifecycle-routes.ts` exposes `registerLifecycleRoutes(app, db, opts)` — generic over the entity ID type, error union, ID parser, and serializer. Per-entity 409 cases (Party's `CannotDeactivateSelfParty` etc.) stay isolated to each entity's `mapDeactivateError` / `mapReactivateError` closure. `validation/lifecycle.ts` is the canonical home for `parseLifecycleBody`; the per-entity duplicates in `validation/parties.ts` and `validation/accounts.ts` were deleted (no external callers).
  - Seed extension (Session 1.4): one sample BankAccount on the dev LegalEntity, linked to account `1020` (Žiro račun) when present, currency EUR, IBAN `HR1210010051863000160`. Per-record idempotency via `BankAccountIbanAlreadyExists` no-op (mirrors the kontni-plan seed pattern).
- **Period (stub: create + status transitions + notes; no closing-entries yet):** implemented in Session 1.5. Carve-out from ADR 0009 — uses `status` enum (`open` → `closed` → `locked`, monotonic), not `is_active`. Documented in ADR 0015. Migration 0012 ships `app.periods` with five CHECKs (kind, status, date-order, closed-consistency, locked-consistency), an `EXCLUDE USING gist` constraint `periods_no_same_kind_overlap` (requires `btree_gist`, added to `scripts/bootstrap-extensions.sql`) preventing same-kind overlap within a (tenant, legal_entity), composite unique `(id, legal_entity_id)` for future Transaction composite-FK targets, tenant-leading composite indexes on `(legal_entity_id)` / `(status)` / `(period_kind)` / `(start_date, end_date)`, and standard tenant-isolation RLS + grants (no DELETE per ADR 0009's spirit).
  - `PeriodId` branded ID in `@bi/core/values/period-id.ts`; `periodIdColumn` Drizzle bridge.
  - `Period` domain type, `parsePeriodKind`, `parsePeriodStatus`, `comparePeriodKindSpecificity` (most-specific-wins ordering: month < quarter < year), `buildMetadataWithStatusHistory` helper (parallel to `buildMetadataWithLifecycleEntry` but writes under `metadata.status_history` with the three-state `PeriodStatusHistoryEntry` shape; will migrate alongside `lifecycle_history` when the audit-log entity lands). `start_date` / `end_date` are calendar dates (`date(..., { mode: 'date' })`) at UTC midnight; serialize as `YYYY-MM-DD` on the wire. `created_by` is `uuid not null` with no FK — Period is the first entity to introduce `created_by`, accepts both real user UUIDs and `SYSTEM_ACTOR_ID` (rationale documented inline in 0012).
  - Repository: `insertPeriod`, `findPeriodById`, `findGoverningPeriod` (most-specific containing period via Drizzle DSL with CASE-based ORDER BY — used by Phase 2 Transaction posting to find the gating period for an `effective_date`), `findContainedFinerOpenPeriods` (close-order check support), `listPeriods` (cursor pagination on `(start_date, id)`, filters: `legalEntityId`, `periodKind`, `status: PeriodStatus[]` multi-value, `asOfDate`), `updatePeriodStatusToClosed`, `updatePeriodStatusToLocked`, `updatePeriodNotesField`, `replacePeriodMetadata`, `isPeriodOverlapViolation` translator (PG `23P01` + `periods_no_same_kind_overlap`).
  - Services (sole sanctioned entry points): `createPeriod`, `closePeriod`, `lockPeriod`, `updatePeriodNotes`. `createPeriod` validates `startDate <= endDate` at the application layer (clean `InvalidDateRange` error rather than the DB CHECK violation), pre-checks LE exists+active, appends an initial `'create'` `status_history` entry. `closePeriod(db, { clock }, id, reason?)` (the clock was added 2026-12-08) rejects `open → closed` until `PERIOD_CLOSE_MARGIN_DAYS` (2) days after the Period's last day, by the UTC date of the clock (`PeriodNotYetClosable` with `closableFrom`; HTTP 409). **This is what keeps a sale from being refused by bookkeeping**: the till dates its postings with a business day, which can be yesterday. It is checked before the next rule. It also rejects if any contained finer-kind Period is still `open` (`CannotClosePeriodWithOpenSubperiods` carrying `offendingPeriods: PeriodId[]`); idempotent on already-closed/locked rows; with reason on idempotent path, appends a no-op status-history entry without moving state-machine columns; without reason, true no-op. `lockPeriod` is `closed → locked` only — `open → CannotLockOpenPeriod` (operators must close before locking). Same idempotency-with-reason pattern. `updatePeriodNotes` editable in any status (notes are operator annotations, not ledger data); empty string and null are stored distinctly (no normalization).
  - HTTP: `GET /v1/periods`, `GET /v1/periods/:id`, `POST /v1/periods`, `POST /v1/periods/:id/close`, `POST /v1/periods/:id/lock`, `PATCH /v1/periods/:id/notes`. Period does NOT use `registerLifecycleRoutes` — three-state machine doesn't fit the deactivate/reactivate binary. Multi-value `?status=open,closed` is the canonical query-param convention for closed-enum multi-value (commented inline in `validation/periods.ts`); future routes adopting the same pattern reference here. Date wire format: `YYYY-MM-DD` calendar dates with strict re-validation (Feb 30 rejected at the parsing boundary).
  - Seed extension (Session 1.5): 17 periods on the dev LegalEntity for calendar-year 2026 — 1 yearly + 4 quarterly + 12 monthly, all `open`. The 12 monthly entries are listed explicitly (not computed in a loop) to make calendar arithmetic bugs (Feb 28, 30/31-day months) impossible to introduce silently. Per-record idempotency via `PeriodOverlap` no-op (the row overlaps with itself on re-seed).
- **SourceRecord (stub: manual ingestion + notes; matching/reconciliation deferred to Phase 4):** implemented in Session 1.6. Carve-out from ADR 0009 (append-only audit data; never deleted or deactivated, including unlinked operator typos — clarified in ADR 0008's "Field-set clarifications" amendment). Migration 0013 ships `app.source_records` with two CHECKs (`source_records_source_system_check` closed-enum paired per ADR 0012, currently `'manual_entry'` only; `source_records_record_type_format_check` open-text format `^[a-z][a-z0-9_]*$` — first OPEN-text discriminator in the codebase), composite `(id, legal_entity_id)` unique for future Transaction composite-FK targets, tenant-scoped `(tenant_id, source_system, external_id)` unique for idempotency, four tenant-leading composite indexes (`legal_entity`, `received_at`, `source_record_type`, `payload_hash` — the last for duplicate-detection lookups), standard tenant-isolation RLS + grants (no DELETE per ADR 0009 carve-out).
  - `SourceRecordId` branded ID in `@bi/core/values/source-record-id.ts`; `sourceRecordIdColumn` Drizzle bridge.
  - `canonicalJsonStringify` utility in `@bi/core/utils/canonical-json.ts` — recursive object-key sort, array order preserved, throws on `undefined` / function / Symbol / BigInt / non-finite numbers (silent JSON drops would change the hash without changing the input shape callers see). First foundational utility outside `values/` and `runtime/`; new top-level `utils/` folder. Drives `payload_hash`.
  - Domain: `SourceRecord`, `SourceSystem` (closed enum, mirrors `SOURCE_SYSTEMS` const), `ProcessingErrorEntry` (typed shape for `processing_errors` jsonb array; 1.6 trusts the DB and casts on the read path — manual entries always write `[]` so the risk is theoretical; backlog "Validate processing_errors shape at row-mapper boundary" covers the upgrade for Phase 4 adapters), `parseSourceSystem` (closed-enum parser, throws on miss like `parseAccountType`), `rowToSourceRecord` mapper. `sourceRecordType` is plain `string` on the domain type — no closed-enum parser; the DB CHECK only enforces format. `rawPayload` and `normalizedData` are `unknown` — arbitrary JSON values.
  - Repository: `insertSourceRecord` (special-cases JS `null` for `rawPayload` via `sql\`'null'::jsonb\`` — postgres-js binds JS null as SQL NULL which would violate NOT NULL; only `raw_payload` needs this since `normalized_data` is nullable), `findSourceRecordById`, `findSourceRecordByExternalId` (tenant + source_system + external_id scoped via RLS), `listSourceRecords` (cursor pagination on `(received_at, id)`, filters: `legalEntityId`, `sourceSystem`, `sourceRecordType` exact match, `receivedAfter` / `receivedBefore` inclusive range, `payloadHash`), `updateSourceRecordNotesField`, `replaceSourceRecordMetadata`. PG-error translators: `isSourceRecordExternalIdUniqueViolation`, `isSourceRecordSourceSystemCheckViolation` (defense-in-depth — unreachable from `ingestManualSourceRecord` since it hard-codes `source_system='manual_entry'`), `isSourceRecordRecordTypeFormatCheckViolation` (defense-in-depth for service-layer pre-validation bypass).
  - Services (sole sanctioned entry points): `ingestManualSourceRecord`, `updateSourceRecordNotes`. The manual-ingestion service hard-codes `source_system = 'manual_entry'`, validates `sourceRecordType` against the same regex as the DB CHECK (yields a clean `InvalidSourceRecordType` typed error rather than a PG violation), validates `rawPayload` is JSON-serializable via `canonicalJsonStringify` (catches `undefined` / `BigInt` / function / Symbol / non-finite numbers → `InvalidRawPayload`), pre-checks LE exists & is active (inactive collapsed into `LegalEntityNotFound` for consistency with `createBankAccount`'s existence-leak hardening), computes `payload_hash` as SHA-256 hex over canonical JSON, sets `received_at = processed_at = now()` from a single `new Date()` (the "preservation = processing" invariant; tests assert literal `getTime()` equality, not within-tolerance), `processing_errors = []`, `created_by = ctx.userId`. Translates the unique violation on `(tenant_id, source_system, external_id)` to `DuplicateExternalId`.
  - `updateSourceRecordNotes` mirrors `updatePeriodNotes`'s shape but with no status restriction (SourceRecord has no status — append-only entirely): notes editable indefinitely; empty string and null distinct, not normalized; idempotent on same value (no UPDATE issued, `updated_at` preserved). JSDoc: notes are operator annotations, not external data; editing them does not violate ADR 0008's preservation rule.
  - HTTP: `GET /v1/source-records`, `GET /v1/source-records/:id`, `POST /v1/source-records/manual`, `PATCH /v1/source-records/:id/notes`. NO generic `POST /v1/source-records` — real adapters are background processes, not HTTP-driven. NO deactivate / reactivate (append-only). DELETE on any path returns 404 (Fastify default not-found handler; not registered). New shared validation helper `apps/api/src/http/validation/json-shapes.ts` exposes `jsonValueSchema` (Zod recursive `object | array | string | number | boolean | null`) — first consumer is `rawPayload`; future jsonb-bodied endpoints reuse. POST body uses `.strict()` so `sourceSystem` (server-derived) is rejected. Operator typo policy documented in the manual-ingest service JSDoc: typo'd records stay; correction is via ingesting a fresh record; Phase 4's `reconciliation_status: 'superseded'` is the eventual escape hatch.
  - Seed extension (Session 1.6): 3 sample SourceRecords on the dev LegalEntity covering object / array / object payload shapes — `paper_receipt` PR-2026-001, `bank_transaction` STMT-2026-Q1-0042, `pos_receipt` POS-2026-04-30-007 (array-shaped). All under `runWithTenantContext({ ..., userId: SYSTEM_ACTOR_ID, roles: [] })` so `created_by = SYSTEM_ACTOR_ID`. Per-record idempotency via `DuplicateExternalId` no-op (mirrors the kontni-plan / bank-account / period seed patterns). Verified: post-seed count = 3; second-seed run = 3 (idempotent).
- **Transaction + TransactionLeg (schema, branded IDs, domain types, read-only repositories):** implemented in Session 2.1. Phase 2 begins. Carve-out from ADR 0009: posted Transactions are immutable; reversal is the supported correction mechanism. Migration 0014 (`bank_accounts_id_legal_entity_unique`) lands first to enable the bank_accounts composite-FK target; migration 0015 (`transactions_and_transaction_legs`) ships both tables paired by composite FKs.
  - **Schema invariants in 0015:** ten-value `source_kind` closed enum (full set from day one; some values reserved-future per the comment block); two-value `status` enum (`'posted'`, `'reversed'`) with `'draft'` reserved-future; `transactions_reversal_mutual_exclusion_check` and the cross-field `transactions_reversal_source_kind_consistency_check` (`source_kind = 'reversal'` iff `reverses_transaction_id IS NOT NULL`); `transactions_posted_at_consistency_check` (simplified for Phase 2; planned three-state shape documented for when draft lands); `transactions_currency_check` paired with `@bi/core` CURRENCY_EXPONENTS per ADR 0012; per-LE-per-year `transactions_le_year_number_unique` backed by the STORED generated column `year_of_effective_date`. Composite-target unique `transactions_id_legal_entity_unique` plus composite reversal self-FKs (`transactions_reverses_in_legal_entity_fk`, `transactions_reversed_by_in_legal_entity_fk`) enforce same-LE for reversal pairs at the DB layer. Standard tenant-isolation RLS + grants (no DELETE per ADR 0009 carve-out).
  - **TransactionLeg schema:** denormalized `tenant_id` and `legal_entity_id`. RLS uses the standard tenant clause shape (no parent subquery); cross-row "leg's tenant matches parent's tenant" enforced by RLS WITH CHECK + service discipline. Cross-row "leg's LE matches parent's LE" enforced by `transaction_legs_parent_in_legal_entity_fk` (composite FK to `transactions(id, legal_entity_id)`). Account / party / bank_account composite FKs (MATCH SIMPLE on the conditional ones) enforce same-LE per dimension. `cash_register_id` is nullable; it had no FK in 2.1 and gained `transaction_legs_cash_register_in_legal_entity_fk` in migration 0018. `direction` closed enum `('debit', 'credit')`; `amount` bigint with positivity CHECK; line_number unique within `(transaction_id)`. GIN index on `tags` for LOB-module jsonb predicates.
  - **Balance trigger:** first DB function and first deferred constraint trigger in the codebase. `app.check_transaction_balance()` is `SECURITY INVOKER` with explicit `set search_path = app, pg_catalog`; aggregates across all legs of the affected Transaction and raises with `errcode = '23000'` and `constraint_name = 'transaction_legs_balance_check'`. Trigger is `CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED`, fires AFTER INSERT/UPDATE/DELETE FOR EACH ROW at COMMIT — over-firing is benign (the function is idempotent on the same post-commit state). Substantial comment block in 0015 establishes the canonical form for future triggers.
  - **TransactionId / TransactionLegId branded IDs in `@bi/core/values`:** parse / unsafe pattern; column-type bridges in `branded-ids.ts`. Brand-distinctness asserted via `@ts-expect-error` against every other branded ID type (LegalEntityId, PartyId, AccountId, BankAccountId, PeriodId, SourceRecordId, and each other) per the existing precedent.
  - **Drizzle declarations (`tables/transactions.ts`, `tables/transaction-legs.ts`):** `TRANSACTION_STATUSES` / `SOURCE_KINDS` / `LEG_DIRECTIONS` consts as the application-layer single source of truth (re-exported from the matching `domain/X.ts`). The generated `year_of_effective_date` uses Drizzle 0.36's `.generatedAlwaysAs(sql\`extract(year from effective_date)::int\`)` API (verified end-to-end: SELECT round-trip yields the computed year; INSERT specifying it directly raises `cannot insert a non-DEFAULT value into column "year_of_effective_date"`). `currency` is plain `text()` (not branded) per the established pattern; the row mapper parses via `parseCurrencyFromDb`.
  - **Domain types (`domain/transaction.ts`, `domain/transaction-leg.ts`):** `Transaction` and `TransactionLeg` immutable shapes (no `Updatable<X>Fields` in 2.1 — services land in 2.2). Closed-enum parsers `parseTransactionStatus`, `parseSourceKind`, `parseLegDirection` throw on miss per ADR 0014. Row mappers `rowToTransaction` / `rowToTransactionLeg` parse currency/closed-enums and pass jsonb (`metadata`, `tags`) through as `Record<string, unknown>`.
  - **Read-only repositories (`transaction-repository.ts`, `transaction-leg-repository.ts`):** `findTransactionById`, `findTransactionByNumber(legalEntityId, year, number)`, `findTransactionLegsByTransactionId` (ordered by `line_number` ASC), `listTransactions` (cursor on `(effective_date, id)`, filters `legalEntityId` / `effectiveDateAfter` / `effectiveDateBefore` / `sourceKind` / `status` (multi-value)). Leg repo: `listTransactionLegsByAccount`, `listTransactionLegsByParty`, `listTransactionLegsByTags` (cursor on `(created_at, id)`, jsonb `@>` predicate for tags). No `?search=` on Transaction listings (no consumer for description search yet). All return `Promise<T | null>` or `Promise<T>`, never `Result` (per ADR 0014).
  - **Test helpers (`test/helpers/bootstrap-transaction.ts`):** test-only convenience that performs raw-SQL Transaction + N legs insert (no posting service exists yet — that's 2.2). `cleanupFinancialTestData` extended to delete `transaction_legs` and `transactions` before the existing parent tables; the deferred balance trigger fires at COMMIT against post-deletion empty leg sets and passes through cleanly.
  - **Test counts (Session 2.1 deltas):** `@bi/core` 236 → 268 tests (+32 for the two new branded IDs). `@bi/financial` 384 → 428 tests (+35 domain parser tests, +10 transaction-repo integration tests, +5 leg-repo integration tests including the deferred-trigger test pair, +9 schema-invariants tests for migration 0015 constraints).
  - **No services or HTTP routes in 2.1.** They were added on 2026-12-04; see the next entry.
- **Ledger writes - posting and reversal:** implemented 2026-12-04. Rules in `docs/domain-model.md`, Transaction, "Posting" and "Reversal". No migration was needed; the 2.1 schema carries it.
  - `postTransaction(tx, input)` and `reverseTransaction(tx, input)` in `@bi/financial/services`. **Unlike every other service they take the caller's open `TenantTx`, not a `Database`**, so a module stores its own record and posts in one transaction (ADR 0017). Contract: `err` means nothing was written and the caller's transaction is still usable; anything unexpected throws. Every rule is checked before the first insert.
  - Other modules call them through `LedgerPosting` in `@bi/financial-api` (implementation `ledgerPosting` in `@bi/financial/api/`), which returns a `PostedTransactionRef`. The input and error types (`PostTransactionInput`, `PostTransactionError`, `ReverseTransactionInput`, `ReverseTransactionError`, `PeriodNotOpenError`) are defined in `@bi/financial-api` and re-exported by `@bi/financial` for `apps/api`. The till is its first user: it posts every receipt this way.
  - Posting rules: active legal entity; at least two legs, positive amounts, one currency, debits equal credits (`checkPostingLegs` in `domain/posting-legs.ts`, pure); every account exists in the legal entity, is active and postable, and matches the currency if pinned; a party or bank account on a leg exists in the legal entity (may be inactive). Leg amounts are `Money`; the Transaction's currency is derived from them. `effectiveDate` must be a `Date` at UTC midnight or the service throws (`assertCalendarDate`).
  - Period rule (`checkPostingPeriod`): refused if **any** Period covering the date is closed or locked (not only the most specific one; `findGoverningPeriod` is not what posting uses); accepted if no Period covers it. No override for closed Periods yet (backlog). `lockPeriodsCoveringDate` takes `FOR SHARE` on those rows, so `closePeriod` waits for postings in flight.
  - Numbering per ADR 0016 inside `insertTransactionWithLegs` (advisory lock per legal entity and year, then `max + 1`). The lock is held until the caller's transaction ends, so callers post last.
  - Reversal: mirror legs with directions flipped, tags and references copied; dated like the original unless a date is given; original becomes `reversed` (row locked `FOR UPDATE` first, so only one of two concurrent reversals succeeds); a reversal cannot be reversed; accounts are not re-checked; reason in `metadata.reversal_reason`.
  - **A Transaction caused by a module's document is reversed only by that module** (2026-12-08). `ReverseTransactionInput.onBehalfOfModule` names it; without it, or with another module's key, `reverseTransaction` returns `TransactionOwnedByModule` and writes nothing. `POST /v1/transactions/:id/reverse` names no module (its body is strict), so a receipt's entry cannot be reversed by hand: 409. A module naming itself for an entry that is not a module's document is a programming error and throws.
  - Source kinds a caller may pass: `adjustment`, `opening_balance`, `system`, and since 2026-12-08 `module_document` (ADR 0022, financial migration 0019). **A module that posts for one of its own documents uses `module_document` with `sourceModule` (its module key) and `sourceId` (the document's id)**; `PostTransactionInput` is typed so that the two are required with that kind and impossible with the others. The column `source_module` and three constraints hold it in the database. A document causes at most one Transaction: `postTransaction` refuses a second with `SourceDocumentAlreadyPosted` (the caller's transaction stays usable), and the unique index `transactions_module_document_unique` stops two that race (that test fails with the index dropped). A malformed key or id throws. A reversal names no module.
  - HTTP: `GET /v1/transactions` (headers, cursor on `(effectiveDate, id)`), `GET /v1/transactions/:id` (with legs), `POST /v1/transactions` (manual entry; `sourceKind` is `adjustment` or `opening_balance` only; amounts are integer minor units in the body's `currency`), `POST /v1/transactions/:id/reverse` (201 with the reversal). 400 malformed or leg rules, 404 anything not found, 409 period not open / account unusable / already reversed. No PATCH or DELETE.
  - Each of the three locks was checked by removing it and watching its test fail: the number lock, the row lock on the original, and the share lock on Periods.
  - Not done: no event is published, tag keys are not validated, the seed posts nothing. (`cash_register_id` on a leg is accepted since 2026-12-07; see BusinessPremises and CashRegister below.)
- **TaxClass (full CRUD):** implemented 2026-12-07. Model in `docs/domain-model.md` "TaxClass"; rates and the split rule in ADR 0020. Migration 0017 ships `app.tax_classes`: `legal_entity_id` FK, `name` (trimmed, 1-120, paired with `TAX_CLASS_NAME_MAX_LENGTH`), `vat_rate_bp` and `consumption_tax_rate_bp` as `integer` with CHECKs 0-10000 (paired with `BASIS_POINTS_MAX` in `@bi/core`), unique `(tenant_id, legal_entity_id, lower(name))` counting inactive rows, composite-target unique `(id, legal_entity_id)`, deactivation-consistency CHECK, RLS in the `nullif` form, grants without DELETE. `TaxClassId` in `@bi/core/values`; `taxClassIdColumn` bridge.
  - Decisions (2026-12-04): **consumption tax is part of the class**, so a company with venues in towns with different local rates has one drinks class per town; **rates are editable**, and whoever issues a document keeps the rates and amounts it used. A rate of 0 means the tax is not charged.
  - Services `createTaxClass` (both rates required), `updateTaxClass` (name, either rate, metadata; locks the row with `lockTaxClassById`, and appends to `metadata.rate_history` when a rate actually moves, also when the same call replaces `metadata`), `deactivateTaxClass`, `reactivateTaxClass`. `legalEntityId` is create-only. The row mapper lifts the rate columns into `BasisPoints` and throws on a value the CHECKs should have refused.
  - For other modules: `TaxClassLookup` / `TaxClassSummary` in `@bi/financial-api`, implemented by `taxClassLookup` (added 2026-12-07 for the catalog). The summary can be passed to `splitTaxInclusive` as it is.
  - HTTP: `GET/POST /v1/tax-classes`, `GET/PATCH /v1/tax-classes/:id`, `POST /v1/tax-classes/:id/{deactivate,reactivate}`. Rates are integers on the wire (`vatRateBp: 2500`); `consumptionTaxRateBp` defaults to 0 on create, `vatRateBp` is always required. 400 `invalid_vat_rate` / `invalid_consumption_tax_rate` for a rate out of range.
  - Not done: no ledger accounts on a class (the till keeps one set per business unit instead, ADR 0022), no zero-rated/exempt distinction (added with fiscalization). The organization seed creates two classes with placeholder rates. **The actual rates a customer charges are not verified**: VAT on food service was the subject of a law proposal in April 2026; ask the client's accountant before entering demo data.
- **BusinessPremises and CashRegister (full CRUD):** implemented 2026-12-07. Models in `docs/domain-model.md`. Migration 0018 ships both tables and adds the foreign key that 0015 left open on `transaction_legs.cash_register_id`. `BusinessPremisesId` and `CashRegisterId` in `@bi/core/values`.
  - `app.business_premises`: `legal_entity_id` FK, `code` (format CHECK paired with `parseBusinessPremisesCode`; unique `(tenant_id, legal_entity_id, lower(code))` counting inactive rows), `name`, four required address columns (`address_street`, `address_postal_code`, `address_city`, `address_country`; domain type `PremisesAddress`), composite-target unique `(id, legal_entity_id)`. `code` and `legalEntityId` are create-only.
  - `app.cash_registers`: `business_premises_id` with composite FK `cash_registers_premises_in_legal_entity_fk` (so `legal_entity_id`, denormalized, is always the premises'), `code` (format CHECK paired with `parseCashRegisterCode`; unique `(tenant_id, business_premises_id, code)`), `name`, `currency`, nullable `linked_account_id` with composite FK to `accounts`, composite-target unique `(id, legal_entity_id)`. `code`, premises, legal entity and currency are create-only. **No opening balance and no link to a business unit** (decided 2026-12-07): the float belongs to a shift in the till, and the till records which business unit uses which register.
  - Services `createBusinessPremises`, `updateBusinessPremises` (name, address as a whole, metadata), `createCashRegister` (legal entity taken from the premises; premises must be active; linked account must be in that legal entity and match a pinned currency), `updateCashRegister` (name, `linkedAccountId` freely set, changed or cleared, metadata), plus deactivate / reactivate for both. Deactivating a premises does not deactivate its registers.
  - Ledger: a leg may carry `cashRegisterId` (`PostTransactionLegInput` in `@bi/financial-api`). Posting requires the register to exist in the legal entity (`CashRegisterNotFound`), active or not; a reversal copies it. `transaction_legs_cash_register_in_legal_entity_fk` is the database's own check.
  - HTTP: `GET/POST /v1/business-premises`, `GET/PATCH /v1/business-premises/:id`, `GET/POST /v1/cash-registers` (filters `legalEntityId`, `businessPremisesId`), `GET/PATCH /v1/cash-registers/:id`, deactivate / reactivate on both. A register's `code` is a string of digits on the wire. `cashRegisterId` is accepted on the legs of `POST /v1/transactions`.
  - Not done: nothing is sent to the tax authority (the taxpayer registers premises in ePorezna); working hours and activity are not stored; receipt numbers run per register (ADR 0022); per premises is not built. The organization seed creates one premises and one register.
- **Revenue and expenses summary:** implemented 2026-12-07. Definitions in `docs/domain-model.md`, "Revenue and expenses by tag". `summarizeRevenueAndExpenses(tx, { from, to, granularity, tagKey, legalEntityId? })` in `infrastructure/repositories/ledger-summary-repository.ts` returns rows of `{ legalEntityId, tagValue, period, revenue, expenses }` (`Money`, one currency per row). Revenue is credits minus debits on `revenue` accounts, expenses the mirror on `expense` accounts; other account types are ignored, which is what keeps tax out. `period` is `YYYY-MM-DD` (the day, or the first of the month). Legs without the tag come back with `tagValue: null`. Reversals count on their own date. Sums cross the driver as text and become `bigint`. GROUP BY uses select-list positions because the tag expression has a bind parameter. Not behind `@bi/financial-api`: its only caller is the overview route.

**Modules other than `financial`:**
- **`org` - BusinessUnit (full CRUD):** implemented 2026-12-04. Prose model in `docs/modules/org.md`. Package `@bi/org` (always on, depends on `financial`); there is no `@bi/org-api` yet because no other module calls `org`. Migration `0000_business_units` in `packages/org` ships `app.business_units`: FK `business_units_legal_entity_fk` to `app.legal_entities` (the first foreign key across modules), unique `(tenant_id, lower(name))` counting inactive rows, composite-target unique `(id, legal_entity_id)`, CHECKs `business_units_name_check` (trimmed, 1-120 characters, paired with `BUSINESS_UNIT_NAME_MAX_LENGTH`) and `business_units_deactivation_consistency_check`, standard tenant-isolation RLS and grants (no DELETE). `BusinessUnitId` in `@bi/core/values`. Services `createBusinessUnit(db, deps, input)`, `updateBusinessUnit`, `deactivateBusinessUnit`, `reactivateBusinessUnit`; `legalEntityId` is create-only. A legal entity that is missing, inactive or in another tenant is reported as `LegalEntityNotFound`; that lookup is also what enforces same-tenant, since the FK does not go through RLS. HTTP: `GET/POST /v1/business-units`, `GET/PATCH /v1/business-units/:id`, `POST /v1/business-units/:id/{deactivate,reactivate}`, in `apps/api/src/http/routes/org/` and `validation/org/`; the name is trimmed at the Zod stage. No seed data yet.
- **`org` - the organization as the frontend sees it (industry, outlets, location, business day):** implemented 2026-12-07 (ADR 0021; ADR 0018, amendment of 2026-12-07). Prose in `docs/modules/org.md`, "BusinessUnit" and "Preset". Migration `0004_business_unit_organization_fields` adds to `app.business_units`: `industry` (NOT NULL, CHECK `business_units_industry_check` paired with `INDUSTRIES` in `packages/org/src/domain/industry.ts`: `hotel`, `cafe`, `restaurant`, `nightclub`; existing rows were backfilled as `cafe`), `parent_unit_id` (composite FK `business_units_parent_in_legal_entity_fk`, so an outlet is always in its parent's legal entity; CHECK `business_units_not_own_parent_check`), `city` and `address` (nullable, trimmed, at most 100 and 200 characters, `business_units_location_check`), `business_day_start_hour` (0 to 23, default 0).
  - **The industry is data, not a module.** It decides which screens the frontend opens and which preset applies at creation. Backend code must not branch on it to decide what a unit can do; the module switches do that.
  - **Outlets are one level deep.** `createBusinessUnit` accepts `parentUnitId`; the parent must exist in the tenant (`ParentUnitNotFound`), be active (`ParentUnitInactive`), be in the same legal entity (`ParentUnitInAnotherLegalEntity`) and not be an outlet itself (`ParentUnitIsAnOutlet`). `parentUnitId` is create-only, which is what keeps the rule true: a unit created without a parent can never gain one. An outlet is a full business unit with its own industry, switches, staff and figures.
  - **Presets are per industry.** `Preset.key` is an `Industry`; `validatePresets` requires exactly one preset per industry and the process does not boot otherwise. `createBusinessUnit` takes a required `industry` and applies that industry's preset; `presetKey` and the `UnknownPreset` error are gone. Current list in `apps/api/src/modules.ts`: `cafe`, `restaurant`, `nightclub` each `['catalog', 'till']`, `hotel` `[]`. Changing a unit's industry later does not touch its switches.
  - `UpdatableBusinessUnitFields` is `{ name, industry, city, address, businessDayStartHour, metadata }`; `city` and `address` take `null` to clear.
  - HTTP: `POST /v1/business-units` requires `industry`, accepts `parentUnitId`, `city`, `address`, `businessDayStartHour`, and refuses `preset` (the body is strict). 404 `parent_unit_not_found`; 409 for the other three parent errors. `PATCH` accepts the updatable fields and refuses `legalEntityId` and `parentUnitId`.
  - **`GET /v1/organization`** (`apps/api/src/http/routes/organization.ts`) **belongs to no module**, like the overview: tenant name from `app.tenants` in service mode filtered by the tenant id, legal entities from `@bi/financial`, business units from `@bi/org`, put in tree order by the pure `buildOrganization` in `apps/api/src/http/lib/build-organization.ts`. Answer: `group` (`{ id, name }`, the tenant), `legalEntities` (by name), `businessUnits` (legal entity by legal entity, top-level units by name, each followed by its outlets). Everything active is listed; something inactive only where a listed node refers to it, so no `legalEntityId` or `parentUnitId` in the answer dangles. No parameters, no paging.
  - **Time zone** (2026-12-08, org migration `0005_business_unit_time_zone`): `time_zone`, default `Europe/Zagreb` (`DEFAULT_BUSINESS_UNIT_TIME_ZONE`), updatable, accepted as `timeZone` on POST and PATCH (400 `invalid_time_zone`). The database checks the shape of the name only; an unknown zone written around the application makes the row throw on read. Together with the start hour it gives a unit's business day through `businessDateOf` in `@bi/core`.
  - Not stored yet: the hour the business day ends, trading hours, departments.
- **`org` - module switches, presets and the API guard:** implemented 2026-12-04 (ADR 0018). Migration `0002_business_unit_modules` ships `app.business_unit_modules`, one row per business unit and switchable module: `is_enabled` (no `is_active`; documented carve-out like Period), unique `(business_unit_id, module_key)`, format CHECK on `module_key` paired with `MODULE_KEY_PATTERN` in `@bi/core`, `metadata.switch_history`, standard RLS and grants (no DELETE). Services `getModuleStates`, `enableModule`, `disableModule` (both lock the business unit row with `lockBusinessUnitById` so dependency checks cannot race; idempotent with optional reason) and `checkModuleAccess(tx, ...)`. Rules: a module needs its switchable dependencies on, cannot go off while a dependent is on, always-on modules have no switch, switching on needs an active unit. `Preset` type and `validatePresets` live in `@bi/org`; the list itself is `presets` in `apps/api/src/modules.ts` (it names modules that depend on `org`). Since 2026-12-07 there is one preset per industry and the industry picks it (see the entry above). `createBusinessUnit` switches the preset on in the same transaction; its `deps` are `{ legalEntities, modules, presets }`. HTTP: `GET /v1/business-units/:id/modules`, `POST /v1/business-units/:id/modules/:moduleKey/{enable,disable}`, `GET /v1/presets`. `registerModuleGuard` in `apps/api/src/http/lib/module-guard.ts` builds the `preHandler` for routes under `/v1/business-units/:unitId/<module>/...`: 404 unknown unit, 403 `module_not_enabled`, else sets `request.businessUnit` (read it with `guardedBusinessUnit(request)`). The catalog routes are its first real use. `buildApp` accepts `modules: { registry, presets }` so tests can inject a fixture registry.
- **The owner's overview (`GET /v1/overview`):** implemented 2026-12-07. Described in `docs/architecture.md`, "The owner's overview". **It belongs to no module.** The route in `apps/api/src/http/routes/overview.ts` reads business units from `@bi/org` and the summary above from `@bi/financial` with the tag key `org.unit_id`, and the pure function `buildOverview` in `apps/api/src/http/lib/build-overview.ts` joins them. Reading two modules is allowed here because `apps/api` is the composition root; do not move it into a module. Query: `from`, `to` (`YYYY-MM-DD`, both required), `granularity` (`day` | `month`, required), optional `legalEntityId`; range capped at 366 days for `day` and 3660 for `month` (400 `invalid_range`). Answer: `periods` (every period start in range), `businessUnits` (every active unit, sorted by name, plus inactive ones that have figures; each with its `industry` and `parentUnitId`, `totals` per currency and sparse `periods`; an outlet is a line of its own and its figures are not added to its parent's), `unassigned` (per legal entity: legs with no unit tag, a tag naming no unit, or a unit of another legal entity), `totals`. Amounts are integer minor units without tax; `result` is revenue minus expenses. **Not in it:** gross takings, and what was sold at what time of day. Those need receipt lines and come with the till.
- **`catalog` - article groups and articles:** implemented 2026-12-07. Prose model in `docs/modules/catalog.md`. Package `@bi/catalog`, **the first switchable module**: `{ key: 'catalog', alwaysOn: false, dependsOn: ['org', 'financial'] }`, journal `app.__drizzle_migrations_catalog`.
  - Decisions (2026-12-07): each business unit has its own articles and prices; one price per article, tax included (`Money`, zero allowed, never negative); groups are one level deep; articles are sold by the piece.
  - Migration `0000_article_groups_and_articles`: `app.article_groups` (unique `(tenant_id, business_unit_id, lower(name))`, composite-target unique `(id, business_unit_id)`, `sort_order >= 0`) and `app.articles` (`price_amount` bigint + `price_currency`, unique name per unit, and three composite FKs that make "a venue sells under its own company's tax rates" a fact of the schema: `articles_business_unit_in_legal_entity_fk`, `articles_group_in_business_unit_fk`, `articles_tax_class_in_legal_entity_fk`; `legal_entity_id` is denormalized for them and never supplied by a caller). `ArticleGroupId`, `ArticleId` in `@bi/core/values`.
  - Services take `deps` (`{ businessUnits }` for groups, `{ businessUnits, taxClasses }` for articles) and, for everything after creation, `businessUnitId` plus the id: every read and write is scoped to the unit, and a group or article of another unit is not found. Every write requires an active business unit (`requireActiveBusinessUnit`; a closed venue's catalog is read-only). `createArticle` / `updateArticle` check, only for the values given, that the group is in the unit and active, the tax class is in the unit's legal entity and active, and the price is not negative; so an article keeps a tax class or group deactivated later. No price history is kept.
  - HTTP under `/v1/business-units/:unitId/catalog/` behind the guard: `article-groups` and `articles`, each with list, read, create, PATCH, deactivate, reactivate. A price is `{ "amount": 180, "currency": "EUR" }`. The unit always comes from the path, never from a body.
  - Not done: copying a catalog between units, units of measure, codes and barcodes, modifiers, stock, price history, seed data.
- **`till` - settings, registers and receipts:** implemented 2026-12-08. **Read `docs/modules/till.md` and `docs/adr/0022-till-receipts.md` before changing it.** Package `@bi/till`, switchable: `{ key: 'till', alwaysOn: false, dependsOn: ['catalog', 'org', 'financial'] }`, journal `app.__drizzle_migrations_till`. `TillRegisterId` and `ReceiptId` in `@bi/core/values`. It imports only `-api` packages and writes no table of another module.
  - Migration `0000_till_settings_registers_and_receipts`: `app.till_settings` (one row per business unit, keyed by `business_unit_id`, no generated id and no `is_active`: both documented in the migration; four account columns, each with a composite FK to `accounts(id, legal_entity_id)`), `app.till_registers` (a cash register attached to one unit for good: unique `(tenant_id, cash_register_id)` counting deactivated rows), `app.till_register_years` (the first receipt number of a register's year), `app.receipts`, `app.receipt_lines`, `app.receipt_taxes`. RLS in the `nullif` form on all six.
  - **Receipts are immutable in the database itself.** The application roles have `select, insert` on `receipts`, `receipt_lines` and `receipt_taxes`, and a column-level `update` on the seven fiscal columns of `receipts` only. An `UPDATE` of anything else, and any `DELETE`, is refused with `42501`. Unique: `(tenant_id, cash_register_id, number_year, number)`, `(tenant_id, business_unit_id, client_request_id)`, `(tenant_id, transaction_id)`. CHECKs hold `total > 0`, `total = net + vat + consumption tax`, `line_total = unit_price * quantity`, the tax line's parts adding up, and the fiscal record's consistency. Migration 0001 (cancelling) replaced `receipts_total_positive_check` with sign rules per kind.
  - **Settings.** `setTillSettings(db, deps, { businessUnitId, ...four account ids })` creates or replaces. Each account must be in the unit's legal entity, active, postable, and of the type its role needs (`TILL_ACCOUNT_TYPES`: revenue `revenue`, VAT and consumption tax `liability`, card receivables `asset`). The type rule exists because the overview counts as revenue only what is credited to revenue accounts.
  - **Registers.** `attachTillRegister`, `deactivateTillRegister`, `reactivateTillRegister`, `describeTillRegisters(tx, deps, unitId, { includeInactive })` (with the cash register behind each and its years), `setRegisterFirstNumber` (only while the register has issued nothing in that year; runs under the numbering lock).
  - **`issueReceipt(db, deps, input)`** is the sole way a receipt comes to exist. Input: unit, staff session token, till register, `cash` or `card`, `clientRequestId` (a UUID), lines of `{ articleId, quantity }`. **No amounts come from the client.** In one transaction: staff session and OIB, repeat check, unit / settings / register, articles and tax classes, amounts (`computeReceiptAmounts`, pure: lines grouped by pair of rates, each group split once with `splitTaxInclusive`), then the numbering lock, the clock, the number, the ledger entry, the rows. `err` means nothing was written and no number was used. Returns `{ receipt, lines, taxes, repeated, fiscalizationFault }`.
  - **Numbering.** `lockReceiptNumbering` is an advisory lock per cash register (key prefixed `till.receipt_number:`, so it cannot collide with the ledger's). The clock is read *after* the lock is taken, so on one register a higher number never has an earlier time, and the year is the year of that moment in the unit's time zone. Next number: last + 1, or the year's first number, or 1. The concurrency test fails with the lock removed (checked 2026-12-08).
  - **Ledger.** `postTransaction` with `sourceKind: 'module_document'`, `sourceModule: 'till'`, `sourceId` the receipt's id, dated with the business day. Debit the register's linked account (the leg names the register) for cash or the card receivables account for card; credit revenue, VAT, consumption tax; a zero amount has no leg. Tags `org.unit_id`, `till.receipt_id`, `till.payment_method`. The receipt's id is asked of Postgres first (`newReceiptId`: `select gen_random_uuid()`), because the entry is posted before the row that names it. `PeriodNotOpen` becomes `AccountingPeriodClosed`; any other refusal `LedgerRefused`.
  - **Safe to repeat.** A `clientRequestId` the unit has seen returns that receipt with `repeated: true` and does nothing else; the request is not compared with the original. Two copies that race yield one receipt (re-check under the lock, and the unique index behind it).
  - **Cancelling a receipt (storno)**, implemented 2026-12-08 (till.md "Cancelling a receipt"; ADR 0022, section of that name, with what the Act and the Rulebook say). **A receipt is never edited; `cancelReceipt(db, deps, { businessUnitId, staffSessionToken, receiptId, reason, clientRequestId })` issues a second receipt** of `kind` `cancellation`: the next number of the same register, the original's lines and tax lines with quantities and amounts negated (copied from the receipt, never re-read from the catalog), the same payment method, the name and OIB of whoever cancels, the reason (required, 1 to 500 characters). Whole receipts only; a receipt is cancelled once; a cancellation cannot be cancelled; no time limit. Anyone logged in at the till with an OIB may cancel (decided with the user; no permissions exist yet).
  - **A cancellation is issued on the register that issued the receipt** (our choice, not the law's), because the ledger entry of a cash sale names its register. That register must be active, with its cash register and premises active; no linked account is needed. A composite FK holds it: `receipts_cancels_receipt_fk (cancels_receipt_id, business_unit_id, cash_register_id)`.
  - **Its ledger entry is `reverseTransaction` of the sale's entry**, with `onBehalfOfModule: 'till'`, dated with the business day of the cancellation. So the day of the sale keeps its figures and the cancellation's day is reduced, and a change to the till's settings or a deactivated account cannot block or split a cancellation. `receipts.transaction_id` of a cancellation is the reversal.
  - **The cancelled receipt's row does not change.** "Cancelled by" is looked up: every read joins the cancellation that names the receipt (`Receipt.cancelledByReceiptId`; `ReceiptWithDetails.cancels` / `.cancelledBy` carry the other receipt's number). `listReceipts` takes `kind`.
  - Till migration `0001_receipt_cancellation`: `kind` (CHECK paired with `RECEIPT_KINDS`), `cancels_receipt_id`, `cancellation_reason`; sign CHECKs per kind (`receipts_total_sign_check`, `receipts_parts_sign_check`); line quantities may be negative but not zero; unique `receipts_cancels_receipt_unique`; and **`app.check_receipt_consistency()`, a deferred constraint trigger on the three receipt tables** (`receipts_consistency_check`, errcode 23000): at commit a receipt must have lines and tax lines that add up to its totals, quantities of the sign its kind needs, and a cancellation must cancel a sale and be the negative of its totals. A receipt that no longer exists is skipped, which is what lets test clean-up delete receipts children first in one transaction.
  - Shared by `issueReceipt` and `cancelReceipt`, in `services/issuing-steps.ts`: `requireOperator`, `requireUsableRegister`, `takeNextNumber` (call it only under `lockReceiptNumbering`), `commitThenFiscalize` (on a unique violation from a racing copy it runs the transactional part once more, whose own checks then find the winner).
  - The under-lock "already cancelled?" re-check was verified by removing it: the concurrency test then fails, with the ledger's own guard (`TransactionAlreadyReversed`) still stopping the second reversal.
  - **Till shifts**, implemented 2026-12-08 (till.md "TillShift"; ADR 0022 "Shifts", with what the Act says about cash). **A till shift is a drawer counted in and counted out; it belongs to a register, not to a person.** It is called `TillShift` / `app.till_shifts` because the frontend's "shift" is a line of the staff rota, which another module will own. `TillShiftId` in `@bi/core`.
  - `openTillShift(db, deps, { businessUnitId, staffSessionToken, tillRegisterId, openingFloat })`: anyone logged in (no OIB needed; `requireLoggedIn`), the till set up and the register one a sale could be made from, at most one open shift per register (checked under the numbering lock; unique partial index behind it). `closeTillShift(db, deps, { ..., shiftId, countedCash, note? })`: works out the expected cash (float + cash sales − cash cancellations) under the same lock, stores it with the count, and **requires a note when they differ** (`NoteRequiredForDifference` carries both amounts). Closing asks nothing of the register's state. Cash is `bigint` minor units of the register's currency on input; the domain type holds `Money`.
  - **No sale and no cancellation without an open shift** (`NoOpenShift`, asked under the numbering lock by `requireOpenShift`); every receipt has `shift_id` (NOT NULL). A cancellation belongs to the shift open when it is made, not to the sale's.
  - **A closed shift is closed for good.** Column-level `update` on the six closing columns only, and the trigger `till_shifts_closed_immutable` refuses any update of a closed row, for anyone. No reopening, no correcting a count.
  - **The database keeps receipts out of closed shifts**: `receipts_shift_open_check`, a BEFORE INSERT trigger that locks the shift's row `FOR SHARE` and refuses a closed one; `receipts_shift_of_register_fk` ties a receipt to a shift of its own register. Times of the two rows are deliberately not compared (two servers' clocks need not agree); `closeTillShift` instead never sets `closed_at` before the shift's opening or its last receipt.
  - `computeTillShiftTotals(tx, shift)`: counts of sales and cancellations, totals (cancellations with their negative sign), by payment method, per pair of tax rates, per staff member, and the expected cash. Sums cross the driver as text and become `bigint`. For a closed shift they cannot change.
  - **A shift posts nothing to the ledger.** Float and count are records; a difference is shown, not booked. A shift is not closed by the clock. Cash taken out or put in during a shift is not recorded yet (decided with the user: next slice, with its ledger side).
  - Till migration `0002_till_shifts`. **It adds a NOT NULL column to `receipts` and so fails on a database that already holds receipts**; none exists outside tests.
  - Verified by removing the lock from `closeTillShift`: the "close while selling" test then fails every time, and the insert trigger still keeps the receipt out of the closed shift.
  - **Cash movements**, implemented 2026-12-08 (till.md "CashMovement"; ADR 0022 "Cash movements"). Cash put into or taken out of a register's drawer during a shift, without a sale. Kinds (`CASH_MOVEMENT_KINDS`): `to_safe`, `from_safe`, `paid_out` (needs a description). `TillCashMovementId` in `@bi/core`.
  - `recordCashMovement(db, deps, { businessUnitId, staffSessionToken, tillRegisterId, kind, amount, description?, clientRequestId })`: anyone logged in (no OIB), the register's open shift (under the numbering lock, like a sale), one ledger entry in the same transaction (`module_document`, module `till`, the movement's id; tags `org.unit_id`, `till.cash_movement_id`, `till.cash_movement_kind`), dated with the business day. The drawer's side is the register's linked account and names the register. `to_safe`: debit safe, credit drawer. `from_safe`: the reverse. `paid_out`: debit paid-out, credit drawer. Safe to repeat by `clientRequestId`.
  - **Two more accounts in `till_settings`, both nullable**: `safe_account_id` (must be an `asset` account) and `paid_out_account_id` (must be an `expense` account; decided with the user, so that a payout shows in the owner's overview as the venue's expense). `setTillSettings` replaces the settings whole, so leaving them out clears them; a kind whose account is not set is refused with `CashMovementAccountNotSet`. **Cash the owner takes for himself is `to_safe`, not `paid_out`**, or it shows as a cost.
  - `reverseCashMovement(...)`: a movement is never edited; a wrong one is reversed by a second row of the same kind with the amount negated and a reason, and in the ledger by `reverseTransaction(onBehalfOfModule: 'till')`. Once, never a reversal, and **only while the movement's shift is still open** (`CashMovementShiftClosed`). `CashMovement.reversedByMovementId` is looked up by a join, like a receipt's `cancelledByReceiptId`.
  - A shift's totals carry `cashMovements` (per kind: the count of movements that stand, and their total) and `expectedCash` is now float + cash sales − cash cancellations + `from_safe` − `to_safe` − `paid_out` (`CASH_MOVEMENT_DRAWER_SIGN`).
  - Till migration `0003_till_cash_movements`: the two settings columns with composite FKs; `app.till_cash_movements`, insert-only (grants `select, insert`), with sign and consistency CHECKs, unique client request id, unique `reverses_movement_id`, a composite FK that keeps a reversal in the shift of what it reverses, and the BEFORE INSERT trigger `till_cash_movements_consistency_check` (only into an open shift; a reversal reverses a movement and is its opposite). A BEFORE trigger runs before the row's CHECKs.
  - `withRaceRetry` in `services/issuing-steps.ts` is the shared "run the transactional part once more after a racing copy" used by receipts and movements.
  - Not checked: the 700 EUR limit on cash paid to another business (the till does not know who is paid).
  - **Fiscalization** is a port, `FiscalizationPort { mode, fiscalize(request) }`, with outcomes `accepted` / `rejected` / `unavailable`. `fiscalizeReceipt` runs after the commit in three steps (read, call the port with no transaction open, record) and never undoes a sale: anything but `accepted` leaves the receipt `pending` with the attempt counted and `fiscal_last_error` set. Every attempt after the first is marked `lateDelivery`. The only implementation is `createSimulatedFiscalization({ clock })`: it refuses a VAT rate other than 0, 5, 13 or 25 %, consumption tax above 3 %, and a time in the future or over 30 days old; its ZKI has the real format but is not a signature. **Every receipt it handles has `fiscalMode: 'simulated'` and must be shown with `NOT_FISCALIZED_NOTICE` (»OVO NIJE FISKALIZIRANI RAČUN«).**
  - **Configuration.** `BI_FISCALIZATION_MODE` (`apps/api/src/fiscalization.ts`): `simulated` is the only value. An unknown value stops the boot everywhere; a missing one stops it when `NODE_ENV=production`. `buildApp` takes `fiscalization` so a test can make it fail.
  - HTTP under `/v1/business-units/:unitId/till/` behind the guard: `GET`/`PUT settings`; `GET`/`POST registers`, `POST registers/:id/{deactivate,reactivate}`, `PUT registers/:id/years/:year`; `POST receipts` (staff session in `x-staff-session`; 201 new, 200 repeated; **403 `staff_session_not_valid`, never 401**), `POST receipts/:id/cancel` (`{ reason, clientRequestId }`; answers like a sale, with the cancellation), `GET receipts` (newest first; `businessDateFrom`, `businessDateTo`, `tillRegisterId`, `staffMemberId`, `kind`, `shiftId`), `GET receipts/:id`; `POST registers/:id/shifts` (`{ openingFloat }`), `GET registers/:id/shifts/current` (404 `no_open_shift`), `POST shifts/:id/close` (`{ countedCash, note? }`), `GET shifts` (`tillRegisterId`, `status`), `GET shifts/:id` (with `totals`); `POST registers/:id/cash-movements` (`{ kind, amount, description?, clientRequestId }`; 400 `description_required` for a payout without one), `POST cash-movements/:id/reverse` (`{ reason, clientRequestId }`), `GET cash-movements` (`shiftId`, `tillRegisterId`, `kind`); `PUT settings` also takes `safeAccountId` and `paidOutAccountId`. Cash is integer minor units with no currency beside it. A sale without an open shift is 409 `NoOpenShift`. Amounts are integers in the receipt's `currency`. The operator's OIB is stored and never returned. Refusals: 404 for a register or article not in the unit, 409 for everything about the sale itself.
  - **The trading day**, implemented 2026-12-09 (till.md "The trading day"). `readTradingDay(tx, deps, businessUnitId)` reads receipts and stores nothing: the unit's current business day so far beside the business date seven days earlier, per currency, with the hours of the business day. **Sales are `total_net` (without VAT and consumption tax); a cancellation counts as a negative on the day and in the hour it was made**, which is the ledger's and the overview's rule. Transactions are sales less cancellations; items are pieces. The earlier day "so far" is cut at the same local clock time seven calendar days before now, compared in the unit's time zone inside the query. `buildTradingDay` (pure, `domain/trading-day.ts`) orders the hours by the business day and marks those not reached. `GET .../till/trading-day`, no parameters. No migration: it uses `receipts_tenant_unit_business_date_idx`. No targets exist.
  - **Sales by article**, implemented 2026-12-09 (till.md "Sales by article"). `readArticleSales(tx, businessUnitId, { from, to })`: pieces and sales without tax per article over a range of business dates, cancellations as negatives on their own day. A line holds a price with tax, so an article's line totals are added up per pair of rates and split once (`buildArticleSales`, pure). `GET .../till/article-sales?from=&to=` (both required, at most 366 days; 400 `invalid_query` / `invalid_range`).
  - Presets: `cafe`, `restaurant` and `nightclub` now start with `['catalog', 'till']`. So the catalog cannot be switched off for such a unit while its till is on.
  - Checked on 2026-12-08 on a database built from zero, with the built API as a separate process: seeded venue, log-in, two sales, a repeat, the ledger entry, and the cafe's revenue in `GET /v1/overview`.
  - Not done: taking back part of a receipt, cancelling from another register, an owner's approval of cancellations, changing a receipt's payment method without cancelling it, an expense category per payout, the cash maximum, a day's closing across registers, tips, tables, discounts, receipts for a buyer with an OIB, printing, sending `pending` receipts again on a schedule, a real tax-authority client. The backlog has the open points found while building. The tablet app is `apps/till` (see its entry below).
- **`@bi/catalog-api`:** created 2026-12-08 with `ArticleLookup.findArticles(tx, businessUnitId, ids)`, implemented by `articleLookup` in `@bi/catalog`: the asked articles of one unit, each with its group's name, price and tax class, active or not. The till is its user.
- **`AccountLookup` and `CashRegisterLookup`** joined `@bi/financial-api` on 2026-12-08 (implemented by `accountLookup`, `cashRegisterLookup`). An `AccountSummary` carries `accountType`; a `CashRegisterSummary` carries the premises' code and whether the premises is active. `LegalEntitySummary` gained `oib`.
- **`org` - staff members and PINs:** implemented 2026-12-07. Prose model in `docs/modules/org.md`, "StaffMember". Migration `0003_staff` ships `app.staff_members` (unique `(tenant_id, lower(name))`, partial unique `(tenant_id, oib)`, `pin_hash`, `failed_pin_attempts`, `pin_locked_until`) and `app.staff_business_units` (one row per pair ever assigned, `is_active`; never deleted). `StaffMemberId` in `@bi/core/values`.
  - Decisions (2026-12-07): **a staff member is not a login account** (the tablet is signed in once; people identify themselves with a PIN); name first, then PIN, so PINs need not be unique; one person works at several venues, across legal entities, with one PIN; five wrong PINs lock the person for five minutes; the OIB is optional on the staff member, and the till will refuse a sale by someone without one (ADR 0022: the operator's OIB is mandatory in every receipt message).
  - **PIN handling.** `Pin` (4 to 8 digits) and `parsePin` live in `packages/org/src/domain/pin.ts`; the parser's error carries a `reason`, never the input. `hashPin` / `verifyPinHash` use scrypt from `node:crypto` (no dependency), stored as `scrypt:N:r:p:salt:key`. The `StaffMember` domain type has no PIN field, so nothing that leaves the package can carry one. Never log, return or put a PIN on an error.
  - Services: `createStaffMember`, `updateStaffMember` (`name`, `oib` incl. `null`, `businessUnitIds` as the whole list, `metadata`), `setStaffPin` (also clears the lockout; does not ask for the old PIN), `deactivateStaffMember`, `reactivateStaffMember`, `verifyStaffPin(db, { clock }, { businessUnitId, staffMemberId, pin })`. A newly added assignment needs an active unit of the tenant; an existing one survives its unit being closed.
  - `verifyStaffPin`: anyone who cannot identify themselves at that venue (unknown, inactive, not assigned, venue missing or closed) is `StaffMemberNotFound` and uses up no try; during a lockout the PIN is not looked at; a wrong PIN is `WrongPin { attemptsLeft }`; the fifth is `StaffPinLocked { lockedUntil }` and resets the count. It locks the staff row with `lockStaffMemberPinState` so parallel guesses are counted one after the other (the test fails without the lock), and it commits a wrong try although it returns `err`. The clock is injected; `buildApp` takes `clock` for that.
  - HTTP: `GET/POST /v1/staff`, `GET/PATCH /v1/staff/:id`, `POST /v1/staff/:id/pin`, deactivate / reactivate, and `POST /v1/business-units/:unitId/staff/:id/verify-pin` (200, `403 wrong_pin`, `423 staff_pin_locked`, 404). **A PIN problem is never 401**: that status means the session is invalid, and a client would sign the tablet out.
  - Not done: anyone signed in to the tenant can manage staff and PINs until roles are enforced (backlog).
- **`org` - staff sessions:** implemented 2026-12-08 (ADR 0022, decision 1; prose in `docs/modules/org.md`, "StaffSession"). **Staff log in once with name and PIN and stay logged in until they log out**; a sale will name the session, never carry a PIN. Migration `0006_staff_sessions` ships `app.staff_sessions` (`token_hash`, `started_at`, `expires_at`, `ended_at`, `ended_reason`; no `is_active`, a documented carve-out; RLS and grants without DELETE). `StaffSessionId` in `@bi/core`.
  - `startStaffSession(db, { clock }, { businessUnitId, staffMemberId, pin })` runs the same PIN check as `verifyStaffPin` in the same transaction (`verifyStaffPinInTx`, internal to the package), so a wrong PIN at log-in is counted and locks out like any other, and returns `{ session, token, staffMember }`. **The token is returned once and only its SHA-256 is stored.** It is 32 random bytes, so it needs no lockout and no slow hash. Never log it.
  - `resolveStaffSession(tx, { businessUnitId, token, now })` returns the session and its staff member, or `null` for every way of not being valid alike: unknown, ended, expired (16 hours, `STAFF_SESSION_MAX_AGE_MS`), another venue, person deactivated or taken off the venue, venue closed. **Nothing is copied into a session**, so those take effect at once. `endStaffSession(db, { businessUnitId, token })` logs out and reports nothing. `setStaffPin` ends every open session of the person.
  - HTTP: `POST /v1/business-units/:unitId/staff/:id/sessions` (201 with `token`, `expiresAt`, `staffMember`; the PIN check's 403 / 423 / 404), `GET .../staff-sessions/current` and `POST .../staff-sessions/end`, both reading the token from the header `x-staff-session` (`readStaffSessionToken` in `apps/api/src/http/lib/staff-session-header.ts`). `current` answers `403 staff_session_not_valid`, never 401; `end` always answers 204.
  - For other modules: `StaffSessionLookup` / `StaffSessionHolder` (`{ sessionId, staffMemberId, name, oib }`) in `@bi/org-api`, implemented by `staffSessionLookup`. The till uses it at every sale.
  - Not done: permissions per staff member (who may cancel a receipt), and any screen that lists or ends other people's sessions.
- **`@bi/org-api`:** created 2026-12-07 with `BusinessUnitLookup` / `BusinessUnitSummary` (`{ id, legalEntityId, name, isActive }`, and since 2026-12-08 `businessDayStartHour` and `timeZone`), implemented by `businessUnitLookup` in `@bi/org/api/`. Modules that depend on `org` use it instead of reading org's tables. `StaffSessionLookup` joined it on 2026-12-08 (see staff sessions above).
- **First cross-module interface:** `LegalEntityLookup` / `LegalEntitySummary` in `@bi/financial-api`, implemented by `legalEntityLookup` in `@bi/financial/api/`. `@bi/financial-api` now depends on `@bi/db` for the `TenantTx` type.
- **`LifecycleHistoryEntry` and `buildMetadataWithLifecycleEntry`** moved from `@bi/financial` to `@bi/core/utils` on 2026-12-04, because `org` is the first user outside the financial module. `@bi/financial` no longer exports them.

**The frontend and the plan from here (ADR 0021, agreed 2026-12-07).**

The screens exist. A colleague built them in a separate repository, `aidea-systems/AIDEA-HoReCa`: a management platform with a group view, four applications chosen by a venue's industry (hotel, cafe, restaurant, nightclub), twelve shared areas and administration, all on sample data generated in the browser. Read `docs/adr/0021-frontend-arrives-piece-by-piece.md` before touching anything related to it. In short:

- **Its screens are used as built.** The backend is shaped to fit them. Change a screen only when the user asks.
- **It moves into `apps/web` piece by piece.** A piece (screens plus the data functions behind them, in its `src/data/repositories`) moves when its backend exists here, and is then changed only here. Do not bulk-import it, restructure it or wire the original to this backend.
- **The original repository is kept as it is**, as the complete sample demo. `apps/web` shows only what is connected; nothing in it runs on sample data.
- **The till is a separate small tablet app**, not part of `apps/web`. The frontend forbids order entry inside it and shows a till's sales as imported figures.
- **The interface is in English.** The one exception is the till's tablet app, which is in Croatian (2026-12-09).
- No meeting is arranged until the till and the hotel booking system are connected. There is no date.

Order of work:
1. **Connect what already has a backend here, part by part.** Done 2026-12-07: the organization as the frontend sees it (backend, see the `org` entry above), and the first piece of `apps/web` (sign-in, the shell, Administration > Organization and > Modules; see the `apps/web` entry below). Done 2026-12-09: the menu from the catalog and the till, the group view from the overview. Still open: employees from staff.
2. **The till.** Its rules are decided and written down: **read `docs/adr/0022-till-receipts.md` and `docs/modules/till.md` before touching it.** Each rule was checked against the Fiscalization Act (NN 89/2025), its rulebook (NN 153/2025) and the Remaris manuals; the ADR says which rule follows which article and which are our own choice. The groundwork is built (2026-12-08): `multiply`, time zones and the business date in `@bi/core`; `module_document` as a cause for ledger entries; the rule that a period cannot be closed until two days after it ends; a time zone per business unit; staff sessions. **The `till` module is built (2026-12-08)**: settings per venue, registers, issuing a receipt with its number, tax lines and ledger entry in one transaction, the fiscalization port with a simulator, reading receipts (see the `till` entry above). **Cancelling a receipt, till shifts and cash movements are built too (2026-12-08), and so is the tablet app, `apps/till`, with cancelling and cash movements (2026-12-08; see its entry below). The cafe's Today screen is on real sales (2026-12-09; see `apps/web` below).** The cafe's Menu is on real sales too, and so is the group's Portfolio (2026-12-09). Next, each as its own approved slice: tables, then the hotel booking system.
3. **The hotel booking system**, then the hotel screens. Roles (receptionist, housekeeper) arrive here. Guest registration with eVisitor and the tourist tax are simulated, like fiscalization.
4. **The group view on real figures**, a walkthrough, then the meeting.
5. The remaining areas one at a time, each built here and followed by its screens.

**`apps/web` - first piece (sign-in, shell, Administration > Organization and > Modules):** implemented 2026-12-07 (ADR 0021, "Settled with the first piece"). Package `@bi/web`, taken from `aidea-systems/AIDEA-HoReCa` at commit `a878006`. **Read `apps/web/README.md` first**: it says how to run it, how to move the next piece, and lists every file that differs from the original and why.
- **123 of its files are identical to the original** (the whole design system, `core/packs`, `core/context`, `core/format` but for its clock, the four packs, the panel and charts of `modules/shared`). Do not reformat or "tidy" them; the pre-commit hook leaves them alone because Biome ignores `apps/web`.
- **Three places make it the real app.** `src/data/repositories` asks the API (a function exists only when its backend does; `src/data/api` has the Supabase client, the request helper and hand-written answer types). `src/core/connected` lists the screens that have arrived; the access rules refuse everything else, so nothing unconnected is in a menu or behind an address. `src/data/repositories/entitlements.ts` maps a screen module to the backend module whose switch it follows (`menu` → `catalog`); a module without a line is shown as planned.
- **Sign-in is real**: email and password against Supabase Auth with the public key; the API verifies the token. The demo persona list did not move. **Until the server has roles, every signed-in user is the Owner at the group** (`ownerPersonaOf` in `src/data/repositories/users.ts`); replace that when roles arrive, do not build on it. Everything read is dropped from the cache when the signed-in user changes.
- **What it reads**: `GET /v1/organization`, `GET /v1/business-units/:id/modules` with its enable and disable actions, and `GET /v1/staff` (to count the people at a unit). The dev server passes `/v1` to the API (`API_PROXY_TARGET`, default `http://localhost:3000`); the API has no CORS rules.
- **Local sign-in needs three things right** (all in `.env.example`): `SUPABASE_URL` exactly as `supabase status` prints it (`http://127.0.0.1:54321`; the token's issuer is compared as text, so `localhost` gives 401), `SUPABASE_JWT_SECRET` empty (the local stack signs with ES256 and the API then uses JWKS), and `BI_DEV_AUTH_BYPASS` empty, or the API ignores tokens altogether.
- **`pnpm db:seed:organization`** (`apps/api/src/seed-organization.ts`) creates five sample venues through `createBusinessUnit` and a sign-in account (`BI_DEV_USER_EMAIL`, `BI_DEV_USER_PASSWORD`) with access to the dev tenant. Since 2026-12-08 it also makes "Caffe bar Centar" ready to sell (`seed-till-demo.ts`: tax classes with **placeholder rates**, a price list, premises `POSL1` with register `1`, till settings with the accounts for cash movements, the register, and a demo waiter when `BI_DEV_STAFF_PIN` is set), and switches on, for venues that already exist, the modules their preset holds today. Since 2026-12-09 a second venue is made ready the same way, the **Lobby bar** inside the hotel (premises `POSL2`, its own price list and demo waiter; `DEMO_VENUES`), so the owner has two venues with figures. With the PIN set each of the two also gets **56 days of trading up to yesterday** (`seed-till-history.ts`): a shift a day and about 5,300 receipts in all, made through the till's own services with the clock set to each moment, from a fixed pattern per venue (`PROFILES`) so the figures are the same after every reset. It takes about five minutes. Only on a register that has issued nothing, because a receipt's number rises with its time; today is left without an open shift. It refuses to run unless `SUPABASE_URL` is this machine. It lives in `apps/api` because it spans `financial`, `org` and the control plane.
- Checked in a headless browser on 2026-12-07 against the real API with the bypass off: sign-in and its errors, the tree, a unit's detail, the context switcher, a module switched off and on (and still off after a reload), unconnected addresses, sign-out. That check is not in CI (backlog).
- **Second piece, 2026-12-09: Today of AIDEA Cafe**, on the till's sales (`GET .../till/trading-day`). `src/apps/cafe/screens/Today.tsx` moved with the format helpers and the pieces of `src/modules/shared` it uses. Three things were decided with the user or found while moving it:
  - **Only what has a backend is on the screen.** The original's three lists (needs attention, low stock, open tasks) are left out until something records them; the daily target too. Do not add a list that is empty because nothing is looked at.
  - **The sales are not "imported".** The source is "AIDEA Till" and the figures are of the moment they were read; the sentences that said "POS import" were reworded, nothing else of the screen was changed.
  - **A home screen follows a backend module.** `UNIT_SCREENS` in `core/connected` lists which screens are here **per application** (`cafe: ['home', 'menu']`), because the same slug is a different screen in each: a cafe's Menu is not a restaurant's. `HOME_NEEDS` in `data/repositories/entitlements.ts` says which backend module it needs (`till`). A cafe with its till off has no Today. Since a venue now has a screen, **the owner lands on the first such venue after sign-in**, not on Administration (the original's rule, which had nothing to act on before).
  - View shapes are the original's, with amounts in whole currency units for display; `data/repositories/sales.ts` converts from minor units once. Nothing computed from a view goes back to the server.
  - **Today reads its figures again every ten seconds** (`REFRESH_MS`), so a sale on the tablet shows on the owner's open screen without a reload.
  - Checked in a headless browser on 2026-12-09 against the built API on a database built from zero, with three sales and a cancellation made through the API: the figures, the hour chart, the navigation, a hotel still unconnected, and Today gone and back with the till's switch.
- **Third piece, 2026-12-09: Menu of AIDEA Cafe.** The price list (`catalog`) with what each product sold in the last 28 completed business days and the 28 before (`GET .../till/article-sales`), best seller first, search, group filter, a drawer per product. `src/modules/analytics/Catalogue.tsx` moved **without allergens, recipes, cost, margin and the Product portfolio tab** (decided with the user: none of them has data here). The price shown is with tax, sales are without; both say so. A cafe with its till off still has Menu, with nothing sold. Checked in a browser on the seeded history: the top seller and its count match the database.
- **Fourth piece, 2026-12-09: Portfolio**, the group's first screen (`src/apps/group`), over `GET /v1/overview` asked for two periods; no backend change. Revenue of the last 28 completed calendar days against the 28 before: for the group, per company, and on a card per venue that opens the venue. **Revenue only** (decided with the user): targets, contribution, labour, margin signal, utilization, ratings and exceptions have nothing behind them, and expenses are left out although the overview returns them, because the only ones in the ledger are till payouts. A company and the group are plain sums of their venues' cards. A venue with no sales says "No sales recorded", not €0. **The owner now lands on Portfolio after sign-in.** Checked in a browser on the seeded history: both venues' cards and the group figure match the ledger.
- Not here yet: everything else of the original, among it the other three group screens. Open questions are in the backlog under "Web app".

**`apps/till` - the till's tablet app (a working day at one register):** implemented 2026-12-08 (ADR 0021, "The till app and the design system"). Package `@bi/till-app`, dev server on port 5174. **Read `apps/till/README.md` first**; the rules behind every screen are the till module's (`docs/modules/till.md`, ADR 0022).
- **What it does**: sign the tablet in (Supabase Auth, like the web app), choose venue and register once, log in with name and PIN, count the drawer in (opens the shift), sell by article group with Cash or Card, show the receipt with the server's »OVO NIJE FISKALIZIRANI RAČUN« notice, list the register's receipts and cancel one (reason by one tap or typed; then "Ring up again"), record cash to the safe, from the safe or paid out and take a wrong one back, count the drawer out with a note when the count differs, log out, sign out. **No backend change was needed for any of it.**
- **It has no design system and no sign-in of its own; it reads `apps/web`'s in place.** `@/design/...` resolves to `apps/web/src/design` (the design files import each other by that name), its stylesheet imports `apps/web/src/index.css`, and three files come in as `@web/...`: `data/api/http`, `data/api/types`, `data/repositories/session`. Its lint rule refuses any other import from `apps/web`. **So a change to `apps/web/src/design` or to those files changes the till**; run both apps' checks. `http.ts` has two things that exist for the till: optional request headers, and `payload` on `ApiError`. The till declares `@bi/web` as a workspace dependency and reads `apps/web/.env.local`.
- **No router.** `src/app/App.tsx` asks four things in turn (tablet signed in? venue and register known? someone logged in? shift open?) and shows the screen for the first "no". `src/screens/Counter.tsx` is where every failure is reported, so "the log-in has ended" (back to the PIN) and "the shift is closed" (back to counting in) are handled once.
- **The tablet sends articles and quantities, never an amount.** The total on the sale screen is for the person; the receipt the server returns is the truth. A ticket gets one `clientRequestId` when it starts and keeps it through every attempt; a new one is made only after a receipt came back. **The ticket lives in `Counter.tsx`**, so it survives a look at the receipts or a cash movement, and "Ring up again" fills it from a cancelled receipt's articles at today's prices (`ticketFromReceiptLines`; an article no longer on sale is left out and named).
- **Receipts and cash movements are never shown from memory.** Each list is read again when opened and shows loading until the answer is in; one receipt is not kept at all (`gcTime: 0`). Found by the browser check: a list reopened after a cancellation showed its old rows for a moment. Do not "optimize" this back.
- **Request ids for taking things back.** A cancellation and a movement's reversal keep one id from the moment their screen opens. A new cash movement keeps its id through retries and gets a new one when what is entered changes.
- **The wording of the three cash choices was agreed with the user** (`text.cash.kinds`): "Take cash to the safe" says it is also for cash the owner takes, because a payout shows in the overview as the venue's cost. A kind whose account is not in the till's settings is shown disabled. The header button is "Cash in / out", not "Cash", which is the pay button's name.
- **What the tablet keeps** (local storage, key `aidea-till-device`): venue, register, and who is logged in with the staff session token. **Never a PIN.** It is cleared when the tablet signs out or a different account signs in. The token is checked against the server when the app starts.
- **One person at a tablet at a time** (decided with the user): a colleague logs in after the first logs out. The shift belongs to the register and carries on.
- **The till is in Croatian** (decided with the user 2026-12-09; the owner's app stays English). All interface text is in `src/text.ts`, and no screen holds a word of its own, `aria-label`s included. Read the three habits at the top of that file before adding a sentence: names stand after a colon or dash, never where they would need a case ending; nothing says "otvorio" or "otvorila"; pieces are "kom". Server error codes are turned into sentences in `src/data/errors.ts` and never shown. The shared sign-in's `SignInError` carries a `reason` so the till can word a failed sign-in itself.
- Checked on 2026-12-08 by a headless browser working a whole day against the built API with real sign-in on a database built from zero (26 steps, among them a wrong PIN, a cash and a card sale, a reload, a cancellation rung up again by card, cash to the safe, a payout taken back, a close whose expected cash follows all of it, and a next shift whose list sets the earlier shift's receipts apart). That check is not in CI (backlog).
- Not here yet: printing, offline, home-screen install, search in receipts, hosting. Open points are in the backlog under "Till app".

Not built yet: table service, the hotel booking system, a real tax-authority client behind the fiscalization port, server-side permissions, connectors.

Invoice, Payment, connectors and multi-currency are parked until a customer needs them (ADR 0017).

**Event bus:** not yet implemented, and `postTransaction` publishes nothing (decided 2026-12-04; nothing subscribes yet). Outbox-backed implementation in `@bi/financial/infrastructure/events` when added.

When implementing something from these lists, remove it from the list as part of the same commit.

---

## References

- `docs/architecture.md` - system overview.
- `docs/domain-model.md` - financial core entities in prose. **Read before changing any financial entity.**
- `docs/modules/<key>.md` - the prose model of each other module, written before its code. **Read before changing that module's entities.**
- `docs/adr/` - architectural decisions.
- `docs/runbooks/` - operational procedures.
- `docs/backlog.md` — noticed-but-not-fixed items with triggers for when to pick them up.
- `README.md` - developer setup and daily commands.
- `apps/web/README.md` - the web app: how to run it, how a piece of the frontend moves in, what differs from the original. **Read before changing anything in `apps/web`.**
- `apps/till/README.md` - the till's tablet app: how to run it, what it reads from `apps/web`, what the tablet keeps. **Read before changing anything in `apps/till`.**