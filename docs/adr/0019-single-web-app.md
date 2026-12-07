# ADR 0019: One web app for all module screens

**Status:** Accepted, amended by ADR 0021 (2026-12-07): the frontend arrives piece by piece from a separate repository, the till is its own tablet app, and the interface language is English.
**Date:** 2026-12-04

## Context

The repository has no user interface. `docs/architecture.md` deferred it until the backend was ready to serve one. ADR 0017 now requires several: a till, table service, a back office, and the owner's overview. ADR 0018 switches capabilities on and off per business unit, and the screens have to follow those switches.

The till and table-service screens run on a tablet at the counter and are operated by touch. The back office and the overview are used at a desk or on a phone. All of them are online against the API (ADR 0017).

## Decision

1. **One web application, `apps/web`, holds every screen.** It is a React and Vite single-page app in strict TypeScript, built to static files. Login and the application shell exist once.
2. **Screens are grouped by module** under `apps/web/src/modules/<key>/`. The shell asks the API which modules are on for the selected business unit and shows only those areas. Hiding a screen is a convenience; the API guard in ADR 0018 is what actually enforces a switch.
3. **The web app talks only to `apps/api`.** It never queries Postgres or Supabase's REST layer. It uses Supabase Auth to sign in and sends the resulting token to the API, which already verifies it (ADR 0010).
4. **Money stays in integer minor units in the browser.** The API sends amounts as integers with a currency; the app formats them for display with `Intl` and performs no floating-point arithmetic on them. Totals, tax and rounding are computed by the API.
5. **Layouts are built for their device.** Till and table service are touch-first for a tablet; back office and overview are responsive.
6. **Left to the first implementation proposal:** routing, data fetching, component and styling libraries, how interface text is organised (Croatian is the first language), and how a member of staff switches user on a shared tablet with a PIN.

## Alternatives considered

- **One app per module or per audience.** Rejected. Each would repeat login, the shell and deployment, and a venue with several capabilities would need several apps open at the counter.
- **A server-rendered framework.** Rejected. Fastify already is the server and holds every rule; a second server tier would add hosting and a second place where logic could settle.
- **A native tablet app.** Deferred. It becomes relevant together with offline operation, which ADR 0017 postpones to its own decision.
- **Angular, Vue or Svelte.** Not chosen. Any would work; React has the largest pool of components for touch interfaces and of people who know it.

## Consequences

**Positive:**
- Shipping a new module's screens is adding a folder, not a deployment.
- Static files can be hosted anywhere and added to a tablet's home screen.
- All business rules stay in one place, the API, where they are tested against a real database.

**Negative:**
- Every screen ships to every user. Bundle size needs attention as modules accumulate; per-module lazy loading is the remedy.
- A till that depends on the network stops when the network does, until the offline decision is made.
- This is the repository's first frontend: it needs its own lint, typecheck and test setup in CI.

**Forward-looking:**
- If a customer needs a branded or restricted client, the module folders are the unit to split along.
