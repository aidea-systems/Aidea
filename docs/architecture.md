# Architecture

High-level overview of the BI Platform. Read this first; then dive into `domain-model.md` for the financial core and the ADRs for specific decisions.

## What this is

A modular business intelligence and management platform for companies operating multiple lines of business (LOBs). The target deployment is multi-LOB SMBs - e.g., a company operating coffee shops and a construction business under common ownership.

The product is **additive to the customer's existing stack**, not a replacement. We read from their accounting/ERP, POS, banking, and fiscal systems; normalize into a unified canonical model; and deliver cross-LOB visibility and insights their existing tools don't provide.

## Three layers

**1. Integration layer - adapters to external systems.**
Each external system (Fiskalizacija, POS like Remaris, banks via PSD2, ERPs like Pantheon or Minimax) gets a dedicated adapter. Adapters are stateless: they fetch or receive data, normalize it into internal events, and hand off. Different adapters operate at different tiers of integration quality (Tier 1: REST/webhooks; Tier 2: scheduled exports; Tier 3: direct DB reads). The adapter interface hides the tier from the rest of the system.

**2. Financial core - the canonical ledger.**
Double-entry bookkeeping. All transactions, invoices, payments, and fiscal records live here. Also owns Parties, Accounts, bank accounts, periods, and SourceRecords (the verbatim external data). This module is the single source of truth for financial state and the data LOB modules query.

**3. LOB modules - domain-specific features.**
Coffee shop, construction, sales, funding, inventory. Each is a separate package. They read from the financial core's public API and subscribe to its events. They own their own operational entities (shops, projects, recipes) but never write financial data directly - all financial posting goes through the financial core.

## How modules communicate

Three patterns, each with a dedicated mechanism:

- **Queries** (read, sync): direct call against a module's public API. Returns data. LOB modules read ledger data this way.
- **Commands** (write, sync): same as queries, but the API call has side effects. Used when a module needs another module to do something and wants a result.
- **Events** (async, broadcast): domain events emitted by a module when something meaningful happens (`financial.invoice.issued`, etc.). Delivered via an outbox-backed event bus. Any module can subscribe; the publisher doesn't know who listens.

The default choice is queries for reads and events for reactions. Commands are rare.

## The deployment shape

One Node process, one Postgres database per environment (provided by Supabase), all modules loaded into the same binary. This is a **modular monolith**, not microservices. Rationale in ADR 0001.

Customers get logical isolation via Postgres Row-Level Security (RLS). Every tenant-scoped table filters by `tenant_id`. Middleware sets the current tenant context on each request. Customers who later require physical isolation get their own Supabase project.

## Multi-tenancy

- **Tenant** - a customer account. One Supabase auth domain, one set of LegalEntities, one isolated slice of data.
- **LegalEntity** - a legal company within a tenant. A tenant may have many (e.g., the coffee shop company and the construction company as two separate legal entities).
- **User** - an authenticated individual. May have access to one or more tenants with specific roles per tenant.

Tenant context is propagated via AsyncLocalStorage at the TypeScript level and via `set_config('app.current_tenant_id', ...)` at the Postgres session level. Both cooperate: middleware sets both at the start of each request.

## Why this is additive, not replacing

Customers' accounting/ERP, POS, and fiscal providers are sticky for legal, operational, and practical reasons. Migrating them is painful and rarely justified. By reading from what they already have and providing a new layer on top, we:

- Onboard in days, not months
- Avoid disrupting bookkeepers and compliance
- Become valuable without being dangerous
- Can defensibly integrate across systems that don't otherwise talk to each other

Our financial ledger is a **canonical mirror**, not the legal system of record. Their ERP stays authoritative. We reconcile, flag discrepancies, and deliver cross-system insight.

## Key technology choices

- **Node 22 + TypeScript strict mode.** Standard, productive, hires easily.
- **Fastify.** Light, structured, TypeScript-first HTTP framework.
- **Drizzle ORM.** Stays close to SQL (important for reporting queries), type-safe, lightweight. Owns schema migrations.
- **Supabase.** Managed Postgres + Auth + RLS. See ADR 0003.
- **pnpm workspaces.** Monorepo management.
- **Biome.** Linter + formatter in one fast tool.
- **Vitest.** Test runner.
- **Outbox pattern over Postgres.** Reliable event delivery without a separate message broker.

## What we've consciously excluded (for now)

- Microservices / service mesh. See ADR 0001.
- Separate frontend app(s). We'll add one when the backend is ready to serve a UI; for MVP pitch, seed data + dashboards backed by one simple frontend is sufficient.
- Background job framework beyond Node timers + pg-based queue. Revisit when load requires it.
- Data warehouse / OLAP. The ledger's Postgres indexes are sufficient for MVP reporting.
- Multi-region deployment. One EU region is enough for Croatian customers.

## Further reading

- `docs/domain-model.md` - financial core entities in prose.
- `docs/adr/` - architectural decisions and their rationale.
- `CLAUDE.md` - working conventions for this repo.
