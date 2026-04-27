# ADR 0001: Modular monolith over microservices

**Status:** Accepted
**Date:** 2026-04-24

## Context

We're building a multi-module BI platform. Multiple modules (financial core, coffee shop, construction, inventory, sales, funding) will eventually coexist. We need to decide on the runtime topology.

The microservices temptation is real because the modular structure maps naturally to services. The counter-temptation is a single monolith with no internal structure, which collapses into a big ball of mud.

## Decision

Build as a **modular monolith**: one deployable process, multiple packages with enforced boundaries, a shared database.

Rules that make the modularity real in code:

- Each module is a separate pnpm workspace package.
- Modules declare dependencies explicitly via `package.json`.
- Modules expose a public API via a separate `*-api` package (types only).
- Other modules import from `*-api`, never from the implementation package.
- Modules communicate via the event bus for async decoupling, via public API calls for sync queries/commands.
- No cross-module database writes. A module that needs to mutate another module's data does so via the other module's API.

When a module genuinely outgrows the monolith (load, isolation, team ownership), extracting it into its own service is straightforward because the boundaries are already real. Until then, we pay zero distributed-systems tax.

## Alternatives considered

- **Microservices from day one.** Rejected. We don't yet know where the right module boundaries land - committing to them as network boundaries would freeze design choices we haven't made well. We'd also pay the full operational complexity (deployment, observability, service mesh, distributed tracing) for no benefit until we have meaningful load.
- **Unstructured monolith.** Rejected. Without enforced boundaries, the codebase collapses into interdependent spaghetti within months. The modular-monolith discipline is what keeps the boundaries real.
- **Hybrid: monolith with some services extracted.** This is the eventual destination for specific modules that grow beyond the monolith's fit. But starting hybrid is premature optimization.

## Consequences

**Positive:**
- One deployable, one thing to operate, simple local dev.
- Refactoring across module boundaries is a code change, not a coordination exercise.
- Feature flags per tenant are trivial (modules are enabled via config).
- The same binary serves all customers; we don't maintain per-customer variants.

**Negative:**
- Vertical scaling is the primary knob; horizontal scaling requires being careful about shared state (job runners, locks).
- No process isolation between modules - a bug in one module's synchronous code can affect the whole API.
- Deployment is coarse-grained - shipping one module's change ships all modules.

**Neutral:**
- Module extraction to separate services is a future option we preserve by maintaining real boundaries now.
