# ADR 0018: Capability modules, presets, and per-unit switches

**Status:** Accepted
**Date:** 2026-12-04

## Context

ADR 0017 makes operational features small modules that are switched on and off. ADR 0001 already says each module is a workspace package with a separate `*-api` package, and mentions in passing that modules are "enabled via config". None of that machinery exists: there is no module registry, there are no switches, and `financial` is the only module with tables.

Two things in the current code block a second module from existing at all:

- **Shared database code lives inside `@bi/financial`.** The client factories, `withTenantTx` / `withExplicitTenant`, `appSchema`, the branded-ID column helper, the migration runner and the control-plane tables (`tenants`, `user_tenant_access`) are all there. ADR 0001 forbids other modules from importing `@bi/financial`, so no other module can open a tenant-scoped transaction.
- **Migrations assume one module.** ADR 0005 says migrations are per module with a single journal table. Drizzle's migrator only applies migrations whose timestamp is newer than the latest row in the journal table, so with one shared table a module's migration that is older than another module's latest one is skipped without an error.

## Decision

### What a module is

1. **A module is a capability**, named for what a business unit can do: `catalog`, `till`, `table-service`. It is two packages, `packages/<key>` (`@bi/<key>`) and `packages/<key>-api` (`@bi/<key>-api`), like `financial` and `financial-api`. ADR 0001's boundary rules apply unchanged.
2. **Modules are always-on or switchable.** `financial` and `org` are always on. Every operational capability is switchable.
3. **Each module exports a `ModuleDefinition`**: its key, whether it is always on, and the module keys it depends on. A module that owns tables also exports its migrations (folder and journal table). The composition root in `apps/api` registers every module and refuses to boot when a dependency is missing or circular. See the clarification at the end about routes.

### Business units, switches and presets

4. **The `org` module owns business units.** A business unit is one operating unit of a legal entity that the owner wants to see as a line in the overview: a cafe, a restaurant, later a construction company. It belongs to exactly one LegalEntity. `org` also owns staff and the switches.
5. **Switches are per business unit**: one row per (business unit, module key). Switching a module on requires its dependencies to be on; switching one off is refused while a module that depends on it is on. Switching off hides and blocks the module for that unit. It never deletes data (ADR 0009).
6. **A preset is data, not code**: a named list of module keys ("cafe/bar", "restaurant") applied when a business unit is created. After that the unit's switches change independently. Supporting a new type of business means adding a preset, plus only the capabilities that do not exist yet.
7. **The API enforces the switches.** Every route of a switchable module is scoped to a business unit. A shared guard resolves the unit under RLS and rejects the request with `module_not_enabled` when the module is off for it. The web app reads the same switch list to decide which screens to show, but the server is the authority.

### Shared database package

8. **`@bi/db` takes over the shared database code** from `@bi/financial`: client factories, `withTenantTx` / `withExplicitTenant`, `appSchema`, the branded-ID column helper, the migration runner, and the Drizzle table definitions for `tenants` and `user_tenant_access`. This is a move, not a redesign. ADR 0010's contract is unchanged: every transaction sets both GUCs, and those two helpers remain the only sanctioned way to do it. `@bi/core` stays free of dependencies.

### Migrations

9. **Each module that owns tables has its own migrations folder and its own journal table**, `app.__drizzle_migrations_<key>`. The runner in `@bi/db` applies modules in dependency order. This amends ADR 0005's "single journal table".
10. **The existing sixteen migrations and their journal `app.__drizzle_migrations` stay exactly as they are and count as `financial`'s.** They also created the `app` schema and the control-plane tables. That history is immutable, so those tables keep being migrated from `financial`'s folder even though their Drizzle definitions move to `@bi/db`.

### Rules between modules

11. **Calls go through `*-api` packages only** (ADR 0001). When a module needs another module's write to commit together with its own, it passes its open tenant transaction to that module's API. This is how the till posts a receipt to the ledger.
12. **No module writes another module's tables. Foreign keys may point from a module to a module it declares as a dependency, never the other way.**
13. **Every ledger leg posted on behalf of a business unit carries the tag `org.unit_id`.** That one tag is what lets the overview group by business unit without knowing which module posted. Module-specific tags use the module key as their namespace (`till.shift_id`). This replaces the `coffee_shop.*` and `construction.*` examples in `docs/domain-model.md`.

## Alternatives considered

- **One package per module with a public and a private entry point.** Rejected. It halves the package count but gives up the boundary that `package.json` dependencies enforce by themselves; the cost of a second package is a few lines of configuration.
- **Switches per tenant only**, as ADR 0001 sketched. Rejected. One owner's cafe and restaurant need different capabilities.
- **Presets as code** (a class or module per business type). Rejected. It recreates the per-business-type modules that ADR 0017 turned down.
- **Shared database code in `@bi/core`.** Rejected. `@bi/core` has no dependencies today, and pulling in Drizzle and the Postgres driver would force them on every consumer.
- **One journal table with globally ordered timestamps.** Rejected. It depends on every author picking a timestamp newer than everything already applied anywhere, and fails silently when they do not.
- **A Postgres schema per module.** Already rejected in ADR 0006.

## Consequences

**Positive:**
- Adding a capability is two packages, a definition and optionally a preset entry. Nothing else in the system changes.
- Switching a capability on for a venue is a data change, which can be shown live.
- Module order is explicit and checked at boot instead of implied by import order.

**Negative:**
- More packages and more boilerplate per capability.
- Every request to a switchable module must name its business unit, and pays for the guard's lookup.
- Foreign keys across modules mean a module cannot be dropped while a dependent still references it.
- Extracting `@bi/db` touches every import of the database helpers in `@bi/financial` and `apps/api`. It changes no behaviour; the existing integration suite is the proof.

**Forward-looking:**
- Implementation order: extract `@bi/db`, add per-module migrations, add the registry and guard, then build `org`. `CLAUDE.md` "Current state" tracks how far that has got.
- Licensing and billing per module are not designed. The switch table is where they would attach.

## Clarification on routes (added 2026-12-04)

As first written, item 3 said a module's definition also says how to register its routes. That is not how it is built. HTTP routes stay in `apps/api`, grouped per module, where every module's routes already live and share the validation, pagination and serialization helpers. Moving HTTP code into each module would first require extracting those helpers into a shared package, which nothing needs yet.

So `ModuleDefinition` (in `@bi/core`) carries identity only: key, always-on flag and dependencies. Migrations are a separate export per module. The composition root pairs a module's key with its routes, and that is where the switch guard from item 7 will be applied. Revisit if `apps/api` grows unwieldy.

## Amendment: a business unit has an industry (added 2026-12-07)

The frontend that arrived on 2026-12-07 (ADR 0021) opens a different set of screens for a hotel, a cafe, a restaurant and a night club. It has to be told which one a business unit is, so the business unit now records it.

This does not bring back a module per type of business. The rule above stands: modules are capabilities, and a type of business is data.

- **`industry` is a field on the business unit**, one of `hotel`, `cafe`, `restaurant`, `nightclub`. It says which screens the frontend opens and which preset applies. No module, table or route is named after an industry.
- **There is exactly one preset per industry**, with the industry as its key. Creating a business unit switches on its industry's preset; there is no separate choice of preset. The check that runs at startup now also refuses to boot when an industry has no preset.
- **The business unit remembers its industry.** As first written, a unit did not remember which preset it came from. It still does not depend on the preset afterwards: its switches change independently, and changing a unit's industry later changes which screens open, not which modules are on.
- **Adding an industry** means a new value in the list, a migration for the database check, a preset, and a set of screens in the frontend.

A business unit can also be an **outlet** of another business unit (a hotel's restaurant or bar): it has a parent, of the same legal entity, one level deep. An outlet is a full business unit in every other respect, with its own industry, switches and figures.
