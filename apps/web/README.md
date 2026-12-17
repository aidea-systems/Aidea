# apps/web

The web app: the screens of the platform, running against the API in this repository.

The screens were built complete, on sample data, in a separate repository (`aidea-systems/AIDEA-HoReCa`). They move here piece by piece: a piece comes when the backend for it exists. Nothing in this app runs on sample data. See `docs/adr/0021-frontend-arrives-piece-by-piece.md`.

## What is here now

- Sign-in with email and password (Supabase Auth, the same accounts the API checks).
- The shell: context switcher with the real group, companies, venues and outlets; sidebar; user menu with theme and sign out.
- Administration > Organization and Administration > Modules, on real data. The module switch changes the server.
- **Administration > Users and roles**: the organisation's users with the roles each holds and where, and the roles that can be handed out. In a user's drawer an owner adds a role at a place, takes one back, gives the person a name and says which staff member they are. Only an owner finds this screen.
- **Portfolio**, the group's first screen: revenue of the last 28 completed days against the 28 before, for the group and on one card per venue, grouped by company. A card opens its venue. It is where an owner lands after sign-in.
- **Today of AIDEA Cafe** (a cafe's home screen), on the sales of this system's own till: sales so far without tax, transactions, average transaction value and items sold, each against the same weekday a week earlier up to the same time, and sales by hour. A cafe whose till is switched off has no Today.
- **Menu of AIDEA Cafe**: the venue's price list with what each product sold in the last 28 completed days, the best seller first, with search, a filter by group and a drawer per product.
- **Analytics** of a cafe, a restaurant and a night club, on the till's receipts: sales without tax, receipts, average receipt and items sold for the last 7, 28 or 90 completed days against as many before, sales by day or week, a breakdown by article group or by part of the day, average sales by weekday and hour over four weeks, and each product's sales. It follows the till's switch. For whoever reads figures, finance included.
- **Today's service of AIDEA Restaurant** (a restaurant's home screen): sales so far without tax, transactions, average transaction value and items sold against the same weekday a week earlier, the service periods (breakfast, lunch, dinner) with what each has sold, what needs attention at the restaurant, and the floor as it stands.
- **Floor and tables of AIDEA Restaurant**: the floor plan by area, each table free or occupied with what is on its bill, four figures about the open bills, and one table's bill article by article. Read again every ten seconds. Nothing is ordered or charged here. It follows the `table-service` switch. Read again every ten seconds. A restaurant whose till is switched off has no Today.
- **Menu of AIDEA Restaurant**: the dishes by section with what each sold in the last 28 completed days, as the cafe's Menu.
- **Today of AIDEA Hotel** (the hotel's home screen): occupancy, ADR and RevPAR for tonight against last night (without VAT), arrivals, departures and guests in the house, rooms by status, how far housekeeping is, what needs attention, and each outlet's sales of today. Read again every ten seconds. For whoever reads figures; the reception still starts on the Front desk.
- **Revenue of AIDEA Hotel**: occupancy, ADR and RevPAR (without VAT) for the last 7, 28 or 90 nights against as many before, their trend by night or week, booking pace and pickup for this week and the seven after, channels and rate plans. For whoever reads figures, finance included.
- **Front desk of AIDEA Hotel**: who is due in, who is in the house and who is due out today, four figures above them, check-in into a room that is ready, check-out with the payment of the guest's bill, a walk-in that is booked and checked in in one go, and the stays that ended with something still to invoice. A hotel lands here.
- **Reservations of AIDEA Hotel**: the booking chart (rooms by days, rooms out of order blocked), the list with search and a filter by status, a new reservation, and a reservation's drawer with its status flow (confirm, check in, check out, cancel, no-show), a change of room and its history.
- **Guest bill of AIDEA Hotel**, the page under a reservation: what the stay comes to by date and department, adding a charge and taking one off, splitting into two bills, a preview marked as not an invoice, and **taking the payment**: the till of this system issues the invoice at the reception's register, and a paid bill opens as its invoice. Paid and Balance are back. An invoice can be **cancelled**, which opens the bill again, and a charge can be added after the guest has left.
- **Rooms of AIDEA Hotel**: every room by floor with its status (occupied, clean, inspected, dirty, out of order), four figures, filters by status and type, and a drawer with the room's stays where it is marked clean, taken out of order and returned to service.
- **Housekeeping of AIDEA Hotel**, the supervisor board: the rooms to clean by status (to clean, in progress, to inspect, inspected), four figures, filters by floor and attendant, a room given to a staff member, started, marked as cleaned and inspected, and the attendants with their rooms. All four hotel screens follow the `accommodation` switch.
- **The guests of a stay**, in a reservation's drawer: who is entered from their identity document, how many are still missing, where each guest's report stands, with a To register tab on the Front desk. Not in the original; the register behind it is simulated and the screen says so.
- Any other venue can be selected and says that nothing is connected for it yet.

Everything else of the original (the rest of the group layer, the rest of the four applications, the shared modules, Integrations, search, notifications, the assistant) is not here yet and is absent from the navigation.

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

**Who you are decides what you see** (ADR 0026). The account in the root `.env` is the owner. The seed makes two more for this app, with the same password and a tag after a plus sign in the address: `…+reception@…` holds Front office at Hotel Dunav and finds the reception's three screens there; `…+housekeeping@…` holds Housekeeping and finds the board. (A third, `…+till@…`, is for the till's tablet and opens nothing here.) Another person is added with `pnpm users:add` (see the root README).

The roles come from the server: `personaOf` in `src/data/repositories/users.ts` builds the signed-in user from `GET /v1/me`, and the access rules of `src/core/access`, which are the original's, decide from those grants what is in a menu and behind an address. The server refuses the same things on its own; a screen never relies on being hidden. An account that holds no role is told so when it signs in.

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
- **`src/data/repositories/entitlements.ts`** says which backend module a screen module follows (`menu` → `catalog`). A module without a line there has no switch on the server and is shown as planned. It has two tables: one for names that mean the same in every application, and one per application, because a hotel's "reservations" (rooms, `accommodation`) and a restaurant's (tables, nothing behind them yet) share a name and nothing else.

## Two things a screen's data function has to know

- **Amounts.** The API speaks whole minor units. The screens were built for amounts in whole currency units (`12.5` is 12,50) and format them themselves, so a repository function converts once, for display, when it builds the view (`src/data/repositories/sales.ts`). Nothing computed from a view is ever sent back to the server.
- **A home screen follows a backend module.** A unit's home has no switch, but a cafe's Today shows its till's sales. `HOME_NEEDS` in `src/data/repositories/entitlements.ts` says which backend module an application's home screen needs; while it is off for a unit, the unit has no home screen. `UNIT_SCREENS` in `src/core/connected` says which screens are here for which application: per application, because a cafe's Menu and a restaurant's are different screens under one name.

## Taking a payment

A guest's invoice is a receipt of the till (ADR 0025). Three things follow for this app.

- **Someone says who they are.** A receipt carries the name and OIB of the person who issues it, and the signed-in user is not a staff member. So the payment form asks for a name and the PIN that person uses at a till (`TakePayment` in `src/apps/hotel/components`). The log-in is kept **in memory only**, inside `src/data/repositories/desk.ts`: the token never reaches a screen, a store on disk or an address, and is gone on a reload, when the signed-in user changes, and when the server says it has ended. A PIN is sent once and kept nowhere.
- **A linked user needs no PIN** (2026-12-15, ADR 0026, decision 15). When the signed-in user is linked to a staff member (Administration > Users), the step reads "Taken by Marta (you)" and logs in through `staff-sessions/mine`; "Someone else" asks for a name and PIN, and "It is me, …" goes back. A refusal (not linked any more, not at this property) falls back to the name and PIN with a sentence. Whom the user is linked to is read from `GET /v1/me` each time the step opens.
- **The reception's drawer is counted in the till app**, on the reception's register, and counted out there. This app opens no shift; without one the server refuses the payment and the form says so.
- **No amount is typed and none is sent.** A bill is paid whole and the server works out what that is. Card or cash.

Cancelling an invoice goes the same way: the till issues the receipt that takes it back, so it asks who is at the desk (`useDeskLogIn` in `src/apps/hotel/components/DeskOperator.tsx`, shared with the payment form) and needs the reception's shift open.

## When the server refuses

A screen that changes something shows the person a sentence, never the server's code. `withSentences(request, sentences)` in `src/data/repositories/errors.ts` turns a refusal whose code is in the table into an `ActionError` carrying that sentence; `actionMessage` in `src/modules/shared/query.ts` is what a dialog shows (the sentence, or "nothing was changed" for anything unexpected). The table lives beside the functions that make the requests (`REFUSALS` in `hotel.ts`). After a change a screen drops what it read about the unit (`invalidateQueries({ queryKey: ['unit', unitId] })`) and reads again; nothing is patched in memory.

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

Taken from `aidea-systems/AIDEA-HoReCa` at commit `a878006`. 127 files are identical to the original, including the whole design system (`src/design`), `src/core/packs`, `src/core/context`, `src/core/terminology`, `src/core/format` but for its clock, the four packs with their configuration, the panel, charts and unit hook of `src/modules/shared`, and the lint and TypeScript configuration.

Changed here, and why:

| File | Change |
|---|---|
| `src/data/repositories/*` | Ask the API in place of the sample data. Only the functions that have a backend exist. |
| `src/core/access/session.ts` | The session is a real sign-in, not a chosen demo persona. |
| `src/core/access/roles.ts` | One template more, `till-device`: the account a till's tablet signs in with (apps/api, ADR 0026). It has no module and no action, so it opens nothing here; it is listed so that Users and roles can name and describe it. |
| `src/apps/admin/screens/Users.tsx` | The users are the server's, not personas. Left out, with nothing to fill them: "Demo persona", "Works on", "On the payroll", job titles; the Position column is the linked staff member. The Role templates tab lists the roles that can be handed out. **Four things are not the original's**, which changes nothing (decided with the user): "Add role", "Take back" beside each role, a name that can be given and changed, "Link to staff member". |
| `src/core/access/useAccess.ts` | A screen that is not in `core/connected` cannot be opened; a unit without screens can still be selected; home is Administration when nothing else is there. |
| `src/core/entitlements/store.ts` | Module states come from the server; a module without a server switch is planned. |
| `src/app/pages/SignIn.tsx` | A real form with its errors. No "Continue as" list of personas, no "Sample data" badge. |
| `src/app/shell/AppShell.tsx` | Waits for the stored session; asks the server only once someone is signed in; offers sign out when the organization cannot be loaded. |
| `src/app/shell/TopBar.tsx` | Context switcher and user menu only. Search, notifications, the assistant and the "Sample data" badge are not here. |
| `src/app/shell/UserMenu.tsx` | No persona switcher and no "Reset demo data". |
| `src/app/router.tsx`, `src/app/routes/guards.tsx`, `src/apps/admin/index.ts` | Only the routes that have a backend. |
| `src/app/routes/UnitApp.tsx` | A unit with nothing to show says "Nothing is connected for this venue yet". The original's "built in Phase N" page is not here. |
| `src/app/providers.tsx` | No demo-data listener; everything read is dropped when the signed-in user changes, and so is whoever had logged in at a reception desk. |
| `src/app/pages/NotFound.tsx` | One sentence no longer mentions demo data. |
| `src/apps/admin/screens/Modules.tsx` | A module without a server switch shows as Planned with its switch disabled; the counts follow; two sentences no longer mention sample data or the demo. |
| `src/apps/admin/screens/Organization.tsx` | Leaves out what the server does not hold (a company's city, trading hours, an empty address, an empty branch under a unit); the error text no longer mentions sample data. |
| `src/apps/*/routes.tsx`, `src/modules/routes.tsx` | Empty until screens move. The cafe's and the restaurant's have Today and Menu; the hotel's has its screens; the shared ones have Employees and Analytics. |
| `src/apps/cafe/screens/Today.tsx` | The three lists below the figures (needs attention, low stock, open tasks) are not here: nothing records them yet, and "nothing needs attention" would be a false comfort. Each returns as built with its module. The sentences that spoke of a POS import speak of the till and of the moment the figures were read; the empty states say that the till is off or that nothing was sold yet. No daily target (the server holds none; the screen already hides it). It reads the figures again every ten seconds, because the till is our own and a sale can be followed as it happens. |
| `src/apps/cafe/screens/Menu.tsx`, `src/modules/analytics/Catalogue.tsx` | No allergens, recipes, estimated cost or margin, and no Product portfolio tab: this system holds no recipes, supplier prices or allergens, and "none declared" would be a claim about food nobody has made. With one tab left there is no tab strip. Added: a Sales column. The price is the price list's, with tax, and says so; sales are without tax. Two figures above the table in place of four. |
| `src/apps/group/**` (but `components/MeasureLegend.tsx`, which is identical) | Portfolio, Compare, Exceptions and the company page (2026-12-15). **Exceptions** are the server's findings (`GET /v1/exceptions`): the server gives a kind and its facts, and `lib/exceptions.ts` words them and picks the screen that deals with each (Front desk's To register or Unpaid tab, Rooms with the room open, else the venue); the original resolves its own sample findings against the packs' routes instead. The "Open exceptions" headline card and a card's "Exceptions" line are as built, for a user who may open the Exceptions screen. Revenue, its change, and **utilization for hotels only** (occupancy: room nights stayed out of those there were); a cafe's, restaurant's or club's utilization is not estimated, because nothing records guests or time at a table, so their cards have no utilization line and Compare shows "—". No target, estimated contribution, labour share, margin signal, guest rating, exceptions, data completeness or import freshness: nothing here records what those rest on. Compare's second tab is "Operations" (utilization only) and is absent for a role that sees no operational data; its drawer has the previous period of revenue and occupancy. The company page has no city; "People with access" reads the server's users (no persona line, no "external" mark). Expenses are left out although the server returns them: the only ones in the ledger are cash paid out of a till, and a "result" from those would mislead. A venue with no sales in either period says "No sales recorded", not €0. Added: revenue per day. |
| `src/modules/team/Employees.tsx`, `src/modules/routes.tsx` | Employees (2026-12-16), on the server's staff records: name, the venues each person works at, whether an OIB is on record, and their two staff permissions. **Trimmed**: no department, job title, employment, hours, next shift, start date, contact details or labour cost, so one of the original's four figures, and no filters by department or employment. **Added**: a second figure, "Without an OIB" (people who cannot issue a receipt), and the owner's actions, none of which the original has: Add employee, Edit, Set PIN, the two permission switches, Deactivate and Reactivate. The owner is whoever may open Users and roles; a manager reads the list and changes nothing. Team's Schedule has not moved: `ITEMS_NOT_HERE` in `core/connected` keeps it out of the menu while its module is here for Employees. Team follows `org`, which is always on (`ALWAYS_ON` in `data/repositories/entitlements.ts`): Modules shows it on, with no switch. |
| `src/modules/analytics/Analytics.tsx` | On the till's receipts (`GET .../till/sales`, and the sales by article the Menu reads). **Only the measures and breakdowns the receipts give**, whatever the pack lists: sales, transactions, average transaction and items; by article group and by part of the day. Left out: the estimated margin card and column, covers and spend per cover, the target line and bar, sales by event, and the quadrant tab (no pack's analytics has one; `Portfolio.tsx` did not move). With four cards the row holds four. The cards' definitions and the empty states speak of the till's receipts, not of the pack's POS import. A group's sales are its articles' sales added up, each with its tax taken out once, so they can differ from the Sales card by a cent or two; a part of the day counts the clock hours the pack gives it, so hours outside every part are in none. `metrics.ts` is identical. A hotel's Analytics is of room nights and has not moved. |
| `src/apps/restaurant/screens/Today.tsx` | **The four cards are the till's**, not the original's: covers booked and seated, spend per cover and no-shows need covers and reservations, which nothing records, so the cards are sales so far, transactions, average transaction and items against the same weekday a week earlier, as on the cafe's Today (decided with the user). The service periods table has each period's hours, its state and its sales so far against the same service a week earlier, in place of covers and spend per cover. "Floor now" is the plan as built, with a table's open bill where the original names the party; the link opens the Floor. Needs attention is the restaurant's part of the Exceptions feed. No prep status, food safety or food-cost alerts. |
| `src/apps/restaurant/screens/Floor.tsx`, `src/apps/restaurant/lib/tables.ts` | **A table has a bill, not a party.** The original seats reservations and walk-ins, moves and releases parties and marks tables to be reset, with the day's reservations and the waitlist beside the plan; none of that is recorded. Here a table is Free or Occupied ("Reserved" and "Needs reset" are gone), an occupied table carries its bill's total (the number of items for a role that sees no figures), and choosing a table lists its bill, read-only. No "Seat a walk-in", no actions on a table, no "Arriving and waiting". **Three of the four cards are not the original's** (decided with the user): beside "Tables free" stand "Bills open", "On open bills" and "Longest open", where the original counts covers. An area with a table nobody has placed is laid out in rows (`rowsLayout`); there is no screen for arranging a plan, so places come from the seed or the API. `lib/tables.ts` has the two statuses; the original's `lib/reservations.ts` did not move. |
| `src/apps/restaurant/screens/Menu.tsx` | The dishes only: no course and service column, no "Served at" filter, no Structure tab and no menu engineering, because nothing records courses, a dish's service periods, recipes or costs. With one tab left there is no tab strip. |
| `src/apps/hotel/screens/Today.tsx` | On the hotel's own records (`GET .../accommodation/today`): the header names "AIDEA" and when the figures were read, not a PMS import. **ADR and RevPAR are without VAT** and "—" for a hotel without bill settings; the view works them out from the server's totals. **Needs attention** is the hotel's part of the Exceptions feed (`modules/shared/exceptions.ts`, moved there from `apps/group` so the two screens share it): the original's incidents, consumption and maintenance have nothing behind them. An outlet with no sale today says "No sales today". |
| `src/apps/hotel/screens/Revenue.tsx` | On the hotel's own records (`GET .../accommodation/revenue`): the header names "AIDEA", not a PMS import. **No GOPPAR**: its card and its chart by month are gone, because nothing records the hotel's costs, so the trend tab holds one chart. Room revenue is **without VAT** and "—" without bill settings; the RevPAR card's footer gives the room nights available instead of "total revenue with extras". Pace starts with the week that holds today. Channels are the reservations due in the period; rate plans are read-only here, and a plan's nights are those stayed in the period. |
| `src/apps/hotel/screens/FrontDesk.tsx` | No expected time of arrival (in the original it is a fixed 15:00, not something anyone enters), no balance column (what a guest owes is worked out on the bill, which is linked), no import chip. Added: a "Due" column, because a guest who was due on an earlier day and has not come stays among the arrivals, and a guest past the departure date stays among the departures and is marked "Was due". The figures count check-ins and check-outs of today. **Added: the Unpaid tab**, the stays that ended with something still to invoice (left without paying, one of two bills open, an invoice cancelled, a charge added afterwards), each with why and how much, so that a company's stay or a guest who left without paying is not forgotten. |
| `src/apps/hotel/screens/Reservations.tsx`, `src/apps/hotel/lib/labels.ts` | No balance and no guest profile; a payment is by card or cash, not by bank transfer; the link to the guest's bill is there from check-in on. A refusal by the server is shown as a sentence. The history names the reader, "Sample data" for the seed, or "Another user": the server has no directory of users to name anyone else from. |
| `src/apps/hotel/screens/GuestBill.tsx` | **A payment is an invoice, not a plain entry**: "Take payment" has the till issue a receipt at the reception's register (see "Taking a payment"). So a bill is paid whole, by card or cash: no amount is typed, no deposit, no bank transfer, and a balance is all of a bill or nothing. A payment in the Payments panel opens the invoice as the till holds it, with the server's notice when no tax authority has seen it. Once a bill is paid nothing on it changes: no charge comes off it and the bill cannot be split. **Added: "Cancel invoice"** in the invoice's dialog, with a reason (decided with the user; the original has no invoices to cancel): the till takes the invoice back with a second receipt, the bill is open again, and the cancelled invoice stays in the Payments panel, struck, beside the one that replaces it. **Added: a charge after check-out**, onto a bill with no invoice; when Bill A is paid it starts Bill B. The original adds charges only while the guest is in the house. **Amounts have VAT in them** and every place that said "net of VAT" says "with VAT". The preview is "Bill preview", carries »OVO NIJE FISKALIZIRANI RAČUN« and its English, shows the VAT and the tourist tax in the total, and names the property only by its name. **Added: a charge can be taken off**, by a click on its row and a reason, until its bill is paid; the original cannot correct a wrong charge, and here a line is never changed, so the charge stays crossed out beside the line that cancels it. The departments offered are those with a tax class at the property. |
| `src/apps/hotel/components/TakePayment.tsx`, `DeskOperator.tsx` | New: the payment form the bill's page and check-out share, and the name-and-PIN step it shares with cancelling an invoice, which a linked user passes without a PIN. In the original each screen has its own payment form, with an amount to type, and nobody says who they are. |
| `src/apps/hotel/components/StayDialogs.tsx` | **Check-out takes the payment, and the payment ends the stay**: the original records a payment and then checks out, two steps; here the invoice and the departure are one, so that the nights on the invoice are the nights stayed. It lists the stay by department with Paid and Balance, as built. **Added: "Check out without payment"**, with a reason that is kept (a company's stay, a dispute); the original refuses an open balance and has no way round it. A property that keeps no bills checks out as before. Check-in and the walk-in are as built. The form's price is worked out the way the server does it and the server's answer is what is stored and shown. Each dialog reads the reservation when it opens, never from memory. |
| `src/apps/hotel/screens/Housekeeping.tsx` | The board for whoever may approve, **"My rooms" for everyone else**, as in the original (2026-12-15, ADR 0026, decision 17). "My rooms" lists the rooms given to the staff member the signed-in user is linked to; without a link it says to ask an owner. It has **no checklist and no consumables**, so a room is started and then completed, with a field for something the clean found; no "Report an issue" (no Maintenance) and no "Found an item" (no lost and found). The board's drawer keeps two buttons the original's does not, **"Start" and "Mark as cleaned"**, for an attendant who does not sign in, and a field for something the clean found. Every clean is a departure clean (no stayover cleans until the hotel's rule is known). No checklist, room standard or consumables, so the drawer has no tabs; no Lost and found tab and no "Register a found item". An attendant has no job title. A room can be given back to nobody. The chip reads "Guest due", not "Arrival today", because a guest who was due earlier counts too. |
| `src/apps/hotel/screens/Rooms.tsx` | The drawer has the room's stays only: no maintenance, no consumption of its cleans, no "Report a fault". "Ready for a guest" does not split clean from inspected. **Added: "Mark as clean"**, which the original does not have. There a room is made clean only by housekeeping's tasks; here the reception can say so too, and the button finishes the room's task on the housekeeping board (ADR 0024). Taking a room out of order says which reservations were moved where, or that nothing was changed and which are in the way. |
| `src/data/repositories/entitlements.ts`, `src/core/entitlements/store.ts`, `src/apps/admin/screens/Modules.tsx` | The switch a screen module follows is asked per application (see "Layers"); Modules passes the unit's application. |
| `src/core/format/clock.ts` | The present. The original's clock can be fixed with `?now=` for the demo. |
| `src/modules/shared/index.ts`, `query.ts`, `ImportChip.tsx` | Only the pieces a connected screen uses; no mention of sample data in the error text; the chip that reads an import by itself did not move, only the one given its source. |
| `src/core/entitlements/store.ts`, `src/core/access/useAccess.ts` | A unit's screens are asked per application (`isUnitScreenHere`), and the home screen is absent while the backend module its figures come from is off for the unit. |
| `vite.config.ts` | The dev proxy for `/v1`. |
| `package.json` | Workspace name; `@supabase/supabase-js` added; `qrcode.react` and Playwright left out until something here uses them. |

New here: `src/core/connected`, `src/data/api`, `src/data/repositories/session.ts`, `src/data/repositories/sales.ts`, `group.ts`, `hotel.ts` and `restaurant.ts` (the original's view shapes, filled from the till, the catalog, the ledger and accommodation, without the fields nothing here can fill), `src/data/repositories/desk.ts` (who takes a payment at a reception, and at which register), `src/data/repositories/errors.ts`, `src/app/connected.test.ts`, `.env.example`.

Not brought over: the sample-data layer (`src/data/{seed,generators,domain,store,types}`), the tests that depend on it, the pattern gallery (`/dev/patterns`), and the Playwright end-to-end tests.

Some default texts inside `src/design/patterns` still say "sample data" (for example the default message of `ErrorState`). Those files are unchanged; every caller in this app passes its own text.
