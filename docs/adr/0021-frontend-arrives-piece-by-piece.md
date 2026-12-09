# ADR 0021: The frontend arrives piece by piece; the till is its own app

**Status:** Accepted
**Date:** 2026-12-07

## Context

ADR 0019 decided on one React and Vite web app in `apps/web` and left its details open, because a colleague was building the screens separately.

That work arrived on 2026-12-07 as a repository of its own, `aidea-systems/AIDEA-HoReCa`: a management platform for an owner of several venues. It has a group view, four applications chosen by a venue's industry (hotel, cafe, restaurant, nightclub), twelve shared areas such as inventory and procurement, and administration. It is about 47,000 lines and 65 screens.

Three properties of it shape this decision:

- **It runs entirely on sample data generated in the browser.** There is no sign-in and no network call.
- **Every screen reaches data through one folder**, `src/data/repositories`, and a lint rule enforces it. The functions there return shapes made for the screens. That folder is where a backend plugs in.
- **Its own rules forbid a till inside it.** Order entry, a cash register and fiscal receipts are out of its scope; it shows a till's sales as imported figures.

Almost none of what it shows has a backend yet. Of its 150 data functions, this repository can answer parts of a handful.

## Decision

1. **The frontend's screens are used as built.** The backend is shaped to fit what they need. A screen is changed only when the user asks for it.

2. **The frontend moves into `apps/web` piece by piece, not all at once.** A piece is a set of screens together with the data functions behind them. A piece moves when its backend exists, and from then on it is changed only here.

3. **The original repository is kept as it is.** It remains the complete demo on sample data. It is not archived, restructured or wired to this backend. It retires when its last piece has moved.

4. **Sample data and real data are never mixed in one app.** The app in this repository shows only what is connected; whatever has not moved yet is simply absent from its navigation. The original repository shows everything, on sample data. At a demonstration these are two addresses.

   Consequence: `apps/web` needs no switch between sample data and the API, and no sample-data generators.

5. **The order.** First the pieces whose backend already exists here: sign-in, the organization, the module switches, then whatever else already has a counterpart. Then the rest, one part at a time, each built here and followed by its screens: the till, the hotel booking system, the remaining areas.

6. **The till is a separate small tablet app**, not an application inside `apps/web`. It is built for a tablet at the counter, and the frontend already treats a till as a separate product whose sales it reads. This amends ADR 0019, which had one web app holding every screen.

7. **The interface language is English**, as built. This replaces "Croatian is the first language" in ADR 0019. Translation is added when a customer needs it.

   *Amended 2026-12-09:* this holds for `apps/web`. The till's tablet app is in Croatian (see "The till app and the design system").

8. **A venue has an industry.** The frontend decides which screens to open from it. See the amendment to ADR 0018 of the same date: the industry is data on the business unit, and one preset exists per industry.

## What this does not decide

- Tooling inside `apps/web` (package manager lockfile, linter, TypeScript version), how its design system is shared with the till app, and how API response shapes are kept in step between the two sides. These are settled in the proposal for the first piece that moves. (Tooling and API shapes were; see "Settled with the first piece" below. The design system was settled when the till app was built; see "The till app and the design system".)
- Hosting of either app.
- How permissions are enforced on the server. The frontend simulates "a role at a place" in the browser; a real version arrives with the first area where different people must see different things.

## Settled with the first piece (added 2026-12-07)

The first piece moved on 2026-12-07: sign-in, the shell, and Administration > Organization and > Modules, taken from the original at commit `a878006`. It settled what the section above left open.

- **Tooling.** `apps/web` is a package of this workspace (`@bi/web`), installed by pnpm with the one lockfile. Inside its folder it keeps the tools the screens were built with: TypeScript 7, Vitest 5, oxlint and the original's formatting. Biome skips the folder. The reason is the rule in point 2: a file can only "move unchanged" if nothing here reformats it or compiles it differently. The price is two toolchains in one repository; the root `lint`, `typecheck`, `test` and `build` run both. Of the roughly 150 files in the first piece, 113 are identical to the original; `apps/web/README.md` lists the rest and why each differs.
- **"Only what is connected", in code.** One file, `src/core/connected`, lists the screens that have arrived. The access rules refuse everything else, so a screen that is not there is in no menu and behind no address, whatever a role would allow. A repository function exists only when its backend does.
- **Sign-in.** Email and password against Supabase Auth, with the public key only; the API verifies the token as before. The original's list of demo personas did not move. Until the server has roles, every signed-in user is treated as the Owner at the group; this is the one place where the browser assumes more than the server has checked, and it is harmless only because the server does not distinguish users of a tenant yet either.
- **Modules.** The screens name modules by what a person opens ("menu", "inventory"); the backend switches capabilities ("catalog"). A small table maps one to the other. A screen module without a line in it has no switch on the server and is shown as planned.
- **API shapes.** The answers the app reads are typed by hand in `src/data/api/types.ts`, from the routes in `apps/api`. No shared package and no generation yet; the backlog says when to revisit.
- **Development.** The dev server passes `/v1` on to the API, so the browser sees one origin and the API has no CORS rules.

Still open: hosting of either app. (How the design system is shared with the till app was settled on 2026-12-08; see the next section.)

## The till app and the design system (added 2026-12-08)

The till's tablet app was built on 2026-12-08 as `apps/till` (package `@bi/till-app`): one working day at one register, from signing the tablet in to counting the drawer out. It settled the last open point about tooling.

- **The till reads the design system where it is.** `apps/till` has no design files. Its build and its TypeScript configuration resolve `@/design/...` to `apps/web/src/design`, and its stylesheet imports `apps/web/src/index.css`. There is one copy in this repository, in the folder where it is identical to the original, and the till looks like the web app because it is drawn by the same files.
- **Sign-in and the request helper are read the same way.** Three files of `apps/web` are imported as `@web/...`: `data/api/http`, `data/api/types` and `data/repositories/session`. A lint rule in `apps/till` refuses every other import from `apps/web`, so the till cannot come to depend on the web app's screens or its data functions. The request helper gained two things for the till, both optional and unused by the web app: extra headers on a request (the staff session), and the server's whole answer on an error (how many PIN tries are left).
- **Same tools as `apps/web`.** TypeScript 7, Vitest 5, oxlint, the same formatting; Biome skips the folder. It follows from the first point: shared files must compile the same way in both apps.
- **One settings file.** The till reads `apps/web/.env.local`; it has the same two public settings and nothing of its own.
- **One person at a tablet at a time** (decided with the user). A staff member logs in with a PIN and stays logged in until they log out; a colleague logs in after that. Several people sharing one tablet at once, each tapping their name before a sale, is not built.
- **No backend change was needed.** The app uses the routes the till, catalog and org modules already had.
- **The till speaks Croatian** (decided with the user on 2026-12-09). The people at a till are the staff of Croatian venues; the owner's app stays English, as built. All of the till's words are in one file, `apps/till/src/text.ts`, which was translated as a whole; there is no switch between languages. The shared sign-in therefore says *why* it failed (`SignInError.reason`) beside its English sentence, and the till words the failure itself. The product's name is not translated.

Alternatives considered for the design system:

- **Copy the design files into `apps/till`.** Rejected. It makes a second copy inside one repository, beside the original in the other, and the two would drift with the first change.
- **Move the design system into a shared package now.** Rejected for now. It takes 58 files out of the folder where they are identical to the original and changes the name every screen imports them by, while most screens have yet to arrive and import `@/design/...`. It becomes the right step once the move is finished or a third app needs the design system.

What it costs:

- The till cannot be built without `apps/web`, and the packages the design files need are installed for `apps/web`. The till declares `@bi/web` as a workspace dependency so that a filtered install brings them.
- A change to the design system or to the three shared files changes two apps. Both apps' checks run from the root scripts and in CI.
- In `apps/till`, `@/` names two folders: `@/design/...` is the web app's, everything else is the till's own.

Still open: hosting of either app.

## Alternatives considered

- **Import the whole frontend at once and switch each area between sample data and the API.** Rejected. It puts 47,000 lines and a second toolchain into this repository before any of it is connected, and every screen would need a notion of where its data comes from. It also invites screens that show real sales next to sample stock.
- **Keep two repositories for good and publish an API description between them.** Rejected. Both sides are worked on from one place now, and a shared repository lets a change to an endpoint and to its screen land together.
- **Put the till inside the frontend as a fifth application.** Rejected. It contradicts the frontend's own scope, and a till has different demands (touch, speed, later offline).
- **Wire the original repository to the backend in place.** Rejected. The user wants it kept as it is, and it is the only complete demo until the pieces have moved.

## Consequences

**Positive:**
- Nothing in `apps/web` is ever fake. What is there works against the real system.
- The complete sample demo stays available and stable throughout.
- Each piece is small enough to review: an endpoint, its screens, and their tests.

**Negative:**
- The same design system exists in two repositories until the move is finished. The rule that a moved piece is changed only here keeps them from drifting in the parts that matter.
- Commit history of the moved files stays in the original repository. A commit that moves a piece names the original commit it was taken from.
- Showing the whole product needs two addresses for a while.

**Forward-looking:**
- The first-sale slice of the till, proposed on 2026-12-07 with six open decisions, resumes after the pieces that already have a backend are connected.
