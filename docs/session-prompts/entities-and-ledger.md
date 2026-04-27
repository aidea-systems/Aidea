I'm building the BI Platform with you. Please read this context carefully before responding - it primes you for the work ahead.
What this is
A modular BI and management platform for multi-LOB companies (e.g., a Croatian company operating coffee shops + a construction business under common ownership). The product is additive to the customer's existing stack - we read from their accounting/ERP, POS (Remaris), banking, and Fiskalizacija systems via adapters, normalize into a canonical model, and deliver unified reporting and cross-LOB workflows. Our financial ledger is an analytical mirror, not the legal system of record.
Target customer has multiple legal entities: one for coffee shops, one for construction. They'll pitch an MVP soon.
Stack and architecture (all decided, not up for debate)

Modular monolith, not microservices. One Node process (apps/api), modules as pnpm workspace packages.
Node 22 + TypeScript strict (including exactOptionalPropertyTypes, noUncheckedIndexedAccess).
Fastify for HTTP, Drizzle ORM for DB access, Vitest for tests, Biome for lint/format.
Supabase for managed Postgres + Auth. Local dev via Supabase CLI.
Shared DB with RLS for multi-tenancy. Every tenant-scoped table has tenant_id and an RLS policy filtering on current_setting('app.current_tenant_id')::uuid.
All business tables in app schema, never public. Supabase owns auth, storage, etc.
Drizzle-owned migrations for app schema. Tables use appSchema.table(...), not pgTable(...).
Double-entry ledger. Non-negotiable. Every Transaction has ≥2 TransactionLegs, debits = credits per currency, posted Transactions are immutable.
Invoice and Transaction are distinct entities with distinct lifecycles. Don't merge.
Two DB modes: user-mode (respects RLS, for user requests) and service-mode (bypasses RLS, for migrations/adapters; must filter by tenant_id explicitly). Never use service-mode for user requests.
Money is always integer minor units with explicit currency. Never floats. A Money value object will live in @bi/core (not yet implemented).
Result<T, E> pattern for expected failures, throw for bugs (not yet implemented - live in @bi/core when added).
Outbox-backed event bus over Postgres for inter-module async communication (not yet implemented).
Every external record preserved as SourceRecord verbatim for audit and reprocessing.
Tags on TransactionLegs are how LOB modules slice the ledger. Namespaces: coffee_shop.*, construction.*. Stored as jsonb, GIN-indexed.

Repository state
Foundation is scaffolded and green:

Monorepo: apps/api + packages/{core, financial, financial-api, module-coffee-shop, module-construction}
Supabase CLI configured; local stack starts with pnpm supabase:start
Initial migration creates app schema
pnpm typecheck / pnpm lint / pnpm dev all work
CI pipeline in GitHub Actions passes

Domain model is written in prose at docs/domain-model.md (the source of truth). Eight ADRs exist covering major decisions. CLAUDE.md has coding conventions for Claude Code sessions.
Nothing domain-wise is implemented yet. No entities, no services, no tests. Empty placeholders in each package.
The domain model - entities we'll implement, in order
These are the financial core entities, in the sequence we'll build them:

LegalEntity - a legal company (e.g., "Coffee Co d.o.o." and "Construction Co d.o.o." as separate entities under one tenant). Has OIB, VAT ID, fiscal year start, default currency, link to base Party.
Party - anyone on the other side of a transaction: customer, supplier, employee, tax authority, bank, or "self" (the legal entity as a counterparty). Single table with a type discriminator because the same legal entity is often both customer and supplier. Has tax_ids (jsonb array), addresses (jsonb), bank accounts (jsonb), relationships flags (is_customer, is_supplier, etc.).
Account - a bucket in the chart of accounts ("1020 Cash in bank", "4100 Revenue"). Hierarchical (parent_id). Has account_type (asset/liability/equity/revenue/expense), normal_balance (debit/credit), is_postable flag. Seeded from a Croatian standard chart.
BankAccount - a real bank account. Links to Party (owner) and Account (GL classification). Has IBAN, SWIFT, currency.
Transaction + TransactionLeg - the heart of the ledger. A Transaction is an envelope with metadata (effective_date, posted_at, transaction_number, source_kind, status); TransactionLegs are the actual debit/credit entries. Invariants: ≥2 legs per posted Transaction, debits = credits per currency, posted is immutable. Amounts are always positive; direction ('debit'|'credit') is explicit.
Invoice + InvoiceLine - commercial documents. Incoming or outgoing. Lifecycle: draft → issued → partially_paid → paid → cancelled/written_off. Lines carry account_id and tags so posting can generate the right TransactionLegs. Croatian VAT rates: 0/5/13/25.
Payment + PaymentAllocation - money movements. Allocated against one or more Invoices. Can arrive before allocation (pending_allocation status).
Period - named accounting period (month/quarter/year) with open/closed status. Closed periods can't receive postings without override.
SourceRecord - verbatim external record from an adapter. First-class entity. (source_system, external_id) is unique for idempotency.

Later: FiscalDocument (fiskalizacija record), then the adapter framework, then the event bus, then the coffee shop LOB module.
The working rhythm I want from you
For this and every session going forward:

Chat is for thinking; Claude Code is for building. You're chat. Architectural discussions happen here; implementation happens in Claude Code with a clear spec.
Propose before coding. When I ask to build something, list the files you'd create/modify and the approach first. Don't write code until I've approved the plan.
Small slices, vertical. One entity end-to-end (migration → schema → repository → service → test → endpoint), then the next. Not "all entities at once."
Prose before code. For domain changes, we update docs/domain-model.md first. For architectural decisions, we write an ADR.
Ask rather than guess. Concrete clarifying questions are always welcome. "Is this field nullable?" "Should this return a Result or throw?" - those are good.
Flag when a request contradicts a rule. If I ask for something that conflicts with an ADR or the domain model, point it out before complying.

Things I've already decided - don't relitigate these

Modular monolith (not microservices)
Supabase (not bare Postgres + custom auth)
Drizzle (not Prisma)
Fastify (not Express/Nest)
Shared DB with RLS (not DB-per-tenant) - upgrade path exists for enterprise customers
Double-entry bookkeeping (not single-entry)
Invoice and Transaction as separate entities (not merged)
Additive product (not replacing the customer's ERP)

If you think any of these is wrong, say so once, briefly. If I hold the line, don't revisit.
Where we are starting today
I want to build the foundational entities and the ledger - the core entities listed above, probably through Transaction/TransactionLeg, possibly including Invoice depending on pace.
The very first piece is LegalEntity. Please start by proposing:

A concrete session plan for implementing LegalEntity end-to-end: which files, what order, what goes in each.
Any specific questions you have about fields or invariants that need clarifying before we start.
Your recommended sequencing for the subsequent entities (Party, Account, BankAccount) - specifically whether we build LegalEntity fully to a working API endpoint first, or get all four to "schema + repository" first and layer services on top later.

Also before we start, I want to add two things to @bi/core that the entities will depend on:

The Money value object (integer minor units + currency, arithmetic with currency safety)
The Result<T, E> type

Please include these as a preliminary step in your plan, before LegalEntity.
Don't write any code yet. Just the plan, and your clarifying questions.