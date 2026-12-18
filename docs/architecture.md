# Architecture

High-level overview of the BI Platform. Read this first; then dive into `domain-model.md` for the financial core and the ADRs for specific decisions.

## What this is

A modular business management platform for owners who run several lines of business - for example a cafe, a restaurant and a construction company under common ownership. The owner sees how all of them are doing in one place.

A business joins the platform in one of two modes (ADR 0017):

- **Native** - it runs on our operational modules: a till, table service, later inventory and others. We are the system of record for what those modules produce, including fiscalized receipts.
- **Connected** - it keeps its existing system, and a connector mirrors that system's data in.

Both modes end in the same ledger, and the ledger is what the owner's overview reads. Native modules are built first; a connector is built when a customer needs one.

**Status, December 2026.** The financial core can post and reverse, and holds tax classes, business premises and cash registers. Business units with per-unit switches and the overview endpoint exist. Five operational modules are built: `catalog`; `till`, which issues receipts and posts each sale to the ledger, with fiscalization simulated; `table-service`, which keeps what a table has ordered until it pays and then has the till issue the receipt; and `accommodation`: a hotel's rooms, reservations, check-in and check-out and the guest's bill, which is paid at departure with a receipt the till issues at the reception's register, so a hotel's revenue is in the ledger and in the owner's overview. A hotel invoice is cancelled the till's way, by a second receipt, and its bill can then be corrected and paid again. A room that becomes dirty gets a housekeeping task, and is clean again when the task is finished. A fifth module, `tasks`, holds work for a venue's departments: a guest's request is said once at the reception and is on housekeeping's list (ADR 0028). Advances, invoices to companies and guest registration are not built. The first piece of the web app is in, and the till has its tablet app (`apps/till`): one working day at one register. Connectors are decided (ADR 0017) but not built. `CLAUDE.md` "Current state" is the detailed list.

## Three layers

**1. Financial core - the ledger.**
Double-entry bookkeeping. Transactions, tax classes, business premises and cash registers live here, along with Parties, Accounts, bank accounts, periods, and SourceRecords (verbatim external data). It is the single source of truth for financial state and the only thing the overview needs to read. It is a management ledger: the customer's accountant keeps the statutory books.

**2. Operational modules - capabilities.**
Small modules, each named for something a business unit can do: `catalog`, `till`, `table-service`, `accommodation`, `tasks`, later inventory, door entry, projects. Each is a separate package that owns its operational entities (articles, receipts, tables, rooms and reservations). Modules never write financial data directly - all posting goes through the financial core's posting service. A type of business is not a module: a cafe, a restaurant or a night club is a preset that switches on a set of capabilities (ADR 0018).

**3. Connectors - adapters to external systems.**
For a business in connected mode, each external system (a POS, banks via PSD2, an ERP) gets a dedicated adapter. Adapters are stateless: they fetch or receive data, preserve it verbatim as a SourceRecord, normalize it, and hand off to the financial core. Adapters operate at different tiers of integration quality (Tier 1: REST/webhooks; Tier 2: scheduled exports; Tier 3: direct DB reads). The adapter interface hides the tier from the rest of the system.

People use all of this through one web application (ADR 0019) that shows only the screens of the modules switched on for the business unit they are working in.

## How modules communicate

Three patterns, each with a dedicated mechanism:

- **Queries** (read, sync): direct call against a module's public API. Returns data. The overview reads the ledger this way.
- **Commands** (write, sync): the same kind of call, with side effects. Used where a write must commit together with the caller's own - the till posts each receipt to the ledger by calling the financial core's posting service inside its own database transaction.
- **Events** (async, broadcast): domain events emitted by a module when something meaningful happens (`financial.transaction.posted`, etc.). Delivered via an outbox-backed event bus (ADR 0007, not built yet). Any module can subscribe; the publisher doesn't know who listens.

Modules call each other only through `*-api` packages, never write each other's tables, and may hold foreign keys only toward modules they declare as dependencies (ADR 0018).

## The owner's overview

The overview is the point of the product: every business an owner runs, side by side. It is one endpoint, `GET /v1/overview`, and it belongs to no module. The API app asks `org` for the tenant's business units and the financial core for revenue and expenses grouped by the tag `org.unit_id` (see `domain-model.md`, "Revenue and expenses by tag"), and joins the two.

- Every active business unit appears, with zeros if nothing was posted. A deactivated one appears only if it has figures in the range.
- An outlet (a hotel's restaurant or bar) is a line of its own and names the unit it is inside. Its figures are not added to that unit's line; a reader that wants "the hotel with everything in it" adds them up.
- Ledger entries that name no business unit, or name one that does not belong to the entry's legal entity, are reported per legal entity as unassigned. The lines of a legal entity therefore always add up to its total.
- Figures are revenue and expenses without tax, per currency, per day or month. What was sold and at what time of day is not in the ledger; those views come from the selling module.
- A venue with rooms also gets its **room nights** over the range, stayed and available, read from `accommodation` (`docs/modules/accommodation.md`, "Room nights"). The group view shows their ratio as the hotel's utilization. It is the one figure in the overview that does not come from the ledger, because a night stayed is not a posting.

Because it reads only the ledger, anything that posts appears in it: a till today, a connector or another module later, with no change to the overview.

## Exceptions

`GET /v1/exceptions` is the owner's second look across the group: what in the records needs someone's attention now. Like the overview it belongs to no module. The API app asks each module that has findings for those of one venue (`readTillFindings` in `till`, `readAccommodationFindings` in `accommodation`), only where that module is switched on, and the pure `buildExceptions` in `apps/api/src/http/lib/build-exceptions.ts` gives each finding a kind, a severity and the moment it began, most severe first and then the oldest.

- **Found, never stored.** Each finding is worked out from the records when the list is read, so dealing with the record makes it go away. Nothing is entered by hand and nothing is acknowledged.
- **No guest's name and no amount a guest owes.** A finding names a venue, a register, a room or a count.
- **Words are the screen's.** The answer carries a kind and its facts; the web app turns them into a sentence and a link.
- **Cut to reach**, like the overview: a caller gets the findings of the venues where they hold `exceptions.read` (owner and managers).

The kinds, with their severity:

| Kind | Severity | What it is |
|---|---|---|
| `receipts-not-fiscalized` | critical | receipts of a venue still not delivered to the tax authority (`fiscal_status` pending) |
| `guests-not-registered` | critical | stays checked in more than a day ago whose guests are not all entered and reported, or with a report the register refused |
| `stays-left-unpaid` | warning | stays that ended with something still to invoice |
| `shift-left-open` | warning | a till shift still open from an earlier business day |
| `arrivals-overdue` | warning | reservations booked or confirmed for an earlier day, neither checked in nor marked a no-show |
| `cash-difference` | note | a till shift closed in the last seven days whose counted cash differed from the expected |
| `room-out-of-order` | note | a room out of order |

## The deployment shape

One Node process, one Postgres database per environment (provided by Supabase), all modules loaded into the same binary. This is a **modular monolith**, not microservices. Rationale in ADR 0001. The web app is a set of static files served separately and talks only to that process.

Customers get logical isolation via Postgres Row-Level Security (RLS). Every tenant-scoped table filters by `tenant_id`. Middleware sets the current tenant context on each request. Customers who later require physical isolation get their own Supabase project.

## Multi-tenancy and structure within a tenant

- **Tenant** - a customer account. One Supabase auth domain, one set of LegalEntities, one isolated slice of data.
- **LegalEntity** - a legal company within a tenant. A tenant may have many (e.g., the cafe company and the construction company as two separate legal entities).
- **Business unit** - one operating unit of a legal entity that the owner wants to see as a line in the overview: a cafe, a restaurant, a night club. Modules are switched on and off per business unit. Each has an industry, which decides the screens the frontend opens for it, and may be an outlet inside another unit of the same legal entity. `GET /v1/organization` returns tenant, legal entities and business units as one tree (see `docs/modules/org.md`).
- **User** - an authenticated individual. May enter one or more tenants. Inside a tenant, what a user may do is their grants: a role held at the group, at a company or at a venue (ADR 0026). The API checks every route against them; Postgres keeps tenants apart, the API keeps roles apart within one.

Tenant context is propagated via AsyncLocalStorage at the TypeScript level and via `set_config('app.current_tenant_id', ...)` at the Postgres session level. Both cooperate: middleware sets both at the start of each request.

## Native and connected

The platform started as connector-only: read from what the customer already has, never replace it. That remains the right answer for systems a customer will not give up, such as a hotel's booking system or the accountant's software. It onboards quickly and disrupts nothing.

It is the wrong answer when the customer wants the tool itself, or has nothing worth connecting to. There we run the operation: the till issues the receipt, numbers it and fiscalizes it, and we carry the legal and operational responsibility that comes with that.

In both modes our ledger is a management ledger. Statutory bookkeeping stays with the customer's accountant; we export to it.

## Key technology choices

- **Node 22 + TypeScript strict mode.** Standard, productive, hires easily.
- **Fastify.** Light, structured, TypeScript-first HTTP framework.
- **Drizzle ORM.** Stays close to SQL (important for reporting queries), type-safe, lightweight. Owns schema migrations.
- **Supabase.** Managed Postgres + Auth + RLS. See ADR 0003.
- **React + Vite.** One single-page web app for all module screens. See ADR 0019.
- **pnpm workspaces.** Monorepo management.
- **Biome.** Linter + formatter in one fast tool.
- **Vitest.** Test runner.
- **Outbox pattern over Postgres.** Reliable event delivery without a separate message broker.

## What we've consciously excluded (for now)

- Microservices / service mesh. See ADR 0001.
- Offline operation of the till. A production till needs it; it gets its own ADR before the first paying customer. See ADR 0017.
- A real fiscalization client. A clearly marked simulator stands in behind the same interface. See ADR 0017.
- Background job framework beyond Node timers + pg-based queue. Revisit when load requires it.
- Data warehouse / OLAP. The ledger's Postgres indexes are sufficient for overview reporting.
- Multi-region deployment. One EU region is enough for Croatian customers.

## Further reading

- `docs/domain-model.md` - financial core entities in prose.
- `docs/adr/` - architectural decisions and their rationale.
- `CLAUDE.md` - working conventions for this repo.
