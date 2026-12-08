# apps/web

The web app: the screens of the platform, running against the API in this repository.

The screens were built complete, on sample data, in a separate repository (`aidea-systems/AIDEA-HoReCa`). They move here piece by piece: a piece comes when the backend for it exists. Nothing in this app runs on sample data. See `docs/adr/0021-frontend-arrives-piece-by-piece.md`.

## What is here now

- Sign-in with email and password (Supabase Auth, the same accounts the API checks).
- The shell: context switcher with the real group, companies, venues and outlets; sidebar; user menu with theme and sign out.
- Administration > Organization and Administration > Modules, on real data. The module switch changes the server.
- A venue can be selected and says that nothing is connected for it yet.

Everything else of the original (the group layer, the four applications, the shared modules, Users, Integrations, search, notifications, the assistant) is not here yet and is absent from the navigation.

## Running it

```bash
# once: the two public settings of this app
cp apps/web/.env.example apps/web/.env.local   # then fill in the anon key

# once: someone to sign in as, and venues to see (local stack only)
#   needs BI_DEV_USER_EMAIL and BI_DEV_USER_PASSWORD in the root .env
set -a; source .env; set +a
pnpm db:seed                 # the dev company, if not done yet
pnpm db:seed:organization    # venues and the sign-in account

# daily
pnpm dev                     # API on :3000, this app on :5173 and the till on :5174, among the watchers
```

Open http://localhost:5173 and sign in with the email and password from the root `.env`.

Two settings of the API decide whether the sign-in is really checked (both are explained in the root `.env.example`):

- `SUPABASE_URL` must be exactly what `pnpm supabase:status` prints (`http://127.0.0.1:54321`, not `localhost`), or the API refuses every token.
- While `BI_DEV_AUTH_BYPASS=1`, the API does not look at tokens at all.

The dev server passes `/v1` on to the API (`API_PROXY_TARGET`, default `http://localhost:3000`), so the browser talks to one origin and the API needs no CORS rules.

## Tools

This folder keeps the tools the screens were built with, so that a file can move here without being touched: TypeScript 7, Vitest 5, oxlint and its own formatting. The rest of the repository uses TypeScript 5, Vitest 2 and Biome, and Biome skips this folder. Dependencies are installed by the workspace's pnpm like everywhere else.

```bash
pnpm --filter @bi/web typecheck
pnpm --filter @bi/web lint       # oxlint; also enforces which layer may import which
pnpm --filter @bi/web test
pnpm --filter @bi/web build
```

The root `pnpm lint`, `typecheck`, `test` and `build` include all four.

## Layers

`app` (composition) → `apps/*` (one application per industry, and administration) → `modules` (shared areas) → `core` → `design`. Data is reached only through `@/data/repositories`. `oxlint.config.ts` enforces all of it.

Three places are what make this app different from the original:

- **`src/data/repositories`** asks the API. In the original these functions answer from generated sample data; here each one is written when its backend exists. `src/data/api` holds the sign-in client, the request helper and the API's answer types (written by hand from the routes in `apps/api`).
- **`src/core/connected`** lists which screens have arrived. A screen that is not listed cannot be opened and is not in the navigation, whatever a role allows.
- **`src/data/repositories/entitlements.ts`** says which backend module a screen module follows (`menu` → `catalog`). A module without a line there has no switch on the server and is shown as planned.

## Read by the till app

`apps/till` has no design system and no sign-in of its own. It reads four things of this app where they are (ADR 0021, "The till app and the design system"): `src/design`, `src/index.css`, and three files, `src/data/api/http.ts`, `src/data/api/types.ts` and `src/data/repositories/session.ts` (with `src/data/api/supabase.ts` behind them). A change to any of them changes the till: run `pnpm --filter @bi/till-app typecheck` and `test` as well, or the root scripts.

Two things in `http.ts` exist for the till and are unused here: extra headers on a request, and `payload` on `ApiError`.

## Moving the next piece

1. Build or confirm the backend for it in `apps/api`.
2. Copy the screens from the original, unchanged, with whatever components they need.
3. Write the repository functions they call, against the API, keeping the view shapes the screens were built for. A field the server does not hold becomes optional and the screen leaves it out; it is never invented.
4. Add the routes (`src/app/router.tsx`, a pack's `routes.tsx`, or `src/modules/routes.tsx`) and list the screens in `src/core/connected`.
5. Update the assertions in `src/app/connected.test.ts` that say the piece is absent.
6. Name the original commit the files were taken from in the commit message, and bring this file's list below up to date.

## What differs from the original

Taken from `aidea-systems/AIDEA-HoReCa` at commit `a878006`. 113 files are identical to the original, including the whole design system (`src/design`), `src/core/packs`, `src/core/context`, `src/core/terminology`, the four packs with their configuration, and the lint and TypeScript configuration.

Changed here, and why:

| File | Change |
|---|---|
| `src/data/repositories/*` | Ask the API in place of the sample data. Only the functions that have a backend exist. |
| `src/core/access/session.ts` | The session is a real sign-in, not a chosen demo persona. |
| `src/core/access/useAccess.ts` | A screen that is not in `core/connected` cannot be opened; a unit without screens can still be selected; home is Administration when nothing else is there. |
| `src/core/entitlements/store.ts` | Module states come from the server; a module without a server switch is planned. |
| `src/app/pages/SignIn.tsx` | A real form with its errors. No "Continue as" list of personas, no "Sample data" badge. |
| `src/app/shell/AppShell.tsx` | Waits for the stored session; asks the server only once someone is signed in; offers sign out when the organization cannot be loaded. |
| `src/app/shell/TopBar.tsx` | Context switcher and user menu only. Search, notifications, the assistant and the "Sample data" badge are not here. |
| `src/app/shell/UserMenu.tsx` | No persona switcher and no "Reset demo data". |
| `src/app/router.tsx`, `src/app/routes/guards.tsx`, `src/apps/admin/index.ts` | Only the routes that have a backend. |
| `src/app/routes/UnitApp.tsx` | A unit with nothing to show says "Nothing is connected for this venue yet". The original's "built in Phase N" page is not here. |
| `src/app/providers.tsx` | No demo-data listener; everything read is dropped when the signed-in user changes. |
| `src/app/pages/NotFound.tsx` | One sentence no longer mentions demo data. |
| `src/apps/admin/screens/Modules.tsx` | A module without a server switch shows as Planned with its switch disabled; the counts follow; two sentences no longer mention sample data or the demo. |
| `src/apps/admin/screens/Organization.tsx` | Leaves out what the server does not hold (a company's city, trading hours, an empty address, an empty branch under a unit); the error text no longer mentions sample data. |
| `src/apps/*/routes.tsx`, `src/modules/routes.tsx` | Empty until screens move. |
| `vite.config.ts` | The dev proxy for `/v1`. |
| `package.json` | Workspace name; `@supabase/supabase-js` added; `qrcode.react` and Playwright left out until something here uses them. |

New here: `src/core/connected`, `src/data/api`, `src/data/repositories/session.ts`, `src/app/connected.test.ts`, `.env.example`.

Not brought over: the sample-data layer (`src/data/{seed,generators,domain,store,types}`), the tests that depend on it, the pattern gallery (`/dev/patterns`), and the Playwright end-to-end tests.

Some default texts inside `src/design/patterns` still say "sample data" (for example the default message of `ErrorState`). Those files are unchanged; every caller in this app passes its own text.
