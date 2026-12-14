# apps/till

The till: a small app for a tablet at the counter. It rings up sales against the API in this repository and nothing else. It is a separate app from `apps/web` on purpose (ADR 0021, point 5): the web app shows a till's sales, it never enters them.

The rules behind every screen are the till module's, not this app's. Read `docs/modules/till.md` and `docs/adr/0022-till-receipts.md` before changing what a screen does.

## What is here now

One working day at one register:

- **Sign in the tablet** with an email and password (Supabase Auth, the same accounts as the web app). Done once; the tablet stays signed in.
- **Say where the tablet is**: the venue (only venues with the till switched on are listed), then the register. Asked once; the tablet remembers.
- **Log in at the till**: tap your name, enter your PIN. A wrong PIN says how many tries are left; a locked one says until when.
- **Count the drawer in**: opens the register's shift with the cash that is in it.
- **Sell**: articles by group, a ticket with quantities, Cash or Card. The tablet sends articles and quantities only; the server reads the prices and returns the receipt.
- **The receipt**: its number, lines, tax rows, total, payment method, ZKI and JIR, and the notice the server sends for a receipt that was not really fiscalized (»OVO NIJE FISKALIZIRANI RAČUN«), shown as it comes.
- **Receipts**: the register's receipts, newest first, with "Show earlier" for older ones. Tapping one shows it. A sale that still stands can be cancelled: a reason (one tap for the usual ones, or typed), a confirming tap, and the server issues the cancellation, which is shown. **Ring up again** then puts the same articles on a new ticket at today's prices, for the usual case of a sale rung up as cash and paid by card.
- **Cash in / out**: cash taken to the safe, brought from the safe, or paid for something (which needs to say what for). The shift's movements are listed below; one that was wrong is taken back with a reason, while its shift is open.
- **Tables**, in a venue that serves them (the `table-service` module on): a "Stolovi" button with the number of open tables, the floor area by area, and a table's own screen: what is on it, a new round put together and put on the table, something taken off with a reason, and the table charged by cash or card. The receipt is an ordinary receipt. A venue without table service sees none of this.
- **Count the drawer out**: the shift's figures, including cash that moved without a sale, the cash counted, and a note when the count differs from what the drawer should hold. Then the closed shift with its difference.
- **Log out** (the person) and **sign out** (the tablet).

One person is logged in at a tablet at a time. A colleague logs in after the first logs out; the shift belongs to the register and carries on.

**A hotel's reception uses this app for its drawer and nothing else.** A hotel has the till switched on because a guest's invoice is a receipt of the till (ADR 0025), so the hotel and its reception register are offered when the tablet is set up. The reception counts its drawer in here in the morning, records cash to the safe, and counts out in the evening; the payments themselves are taken in the web app, at check-out or on a guest's bill, and need that shift to be open. A hotel has no price list, so the sale screen is empty. Its invoices are in the list of receipts and can be opened; they cannot be cancelled here, because only the module they were issued for may ask for that. An invoice is cancelled in the web app, on the guest's bill, and the cancellation then appears in this list like any other.

Not here yet: printing, working without a connection, installing to the home screen, searching receipts by number or date, and changing a receipt's payment method without cancelling it (the server cannot do that yet either).

## Running it

It uses the web app's two public settings, from the same file. If `apps/web/.env.local` exists, there is nothing to set.

```bash
# once, if not done for the web app
cp apps/web/.env.example apps/web/.env.local   # then fill in the anon key

# once: a venue that can sell, an account to sign the tablet in with,
# and a waiter (local stack only)
#   needs BI_DEV_USER_EMAIL, BI_DEV_USER_PASSWORD and BI_DEV_STAFF_PIN in the root .env
set -a; source .env; set +a
pnpm db:seed
pnpm db:seed:organization

# daily
pnpm dev                     # API on :3000, the web app on :5173, the till on :5174
```

Open http://localhost:5174, sign in with the email and password from the root `.env`, choose "Caffe bar Centar" and its register, and log in as the demo waiter with the PIN from the root `.env`.

What the root `.env.example` says about `SUPABASE_URL` and `BI_DEV_AUTH_BYPASS` applies here exactly as for the web app (`apps/web/README.md`, "Running it"). The dev server passes `/v1` on to the API (`API_PROXY_TARGET`, default `http://localhost:3000`).

## What it shares with the web app

The till has no design system of its own and no second copy of sign-in. It reads these files of `apps/web` where they are (ADR 0021, "The till app and the design system"):

| Read as | Files | For |
|---|---|---|
| `@/design/...` | `apps/web/src/design` | Buttons, inputs, tokens, theme. The design files import each other by this name, so it means the same here as there. |
| the stylesheet | `apps/web/src/index.css` | Imported by `src/index.css`: the same Tailwind setup and tokens. |
| the tab's icon | `apps/web/public` | The till's `publicDir`. Without an icon the browser logs a 404 for `/favicon.ico` on every load. |
| `@web/data/api/http` | request helper | Attaches the tablet's sign-in to every request. |
| `@web/data/api/types` | answer types | The organization and module answers. |
| `@web/data/repositories/session` | sign-in | Sign in, sign out, the stored session. |

The first and last of the three `@web` files bring `data/api/supabase.ts` with them. `oxlint.config.ts` refuses any other import from `apps/web`, by `@web/...` or by a relative path.

What follows from it:

- **A change to those files in `apps/web` changes the till.** Run the till's checks too.
- **The till cannot be built without `apps/web`**, and the packages its design files need (Radix, the Supabase client) are installed for `apps/web`. The till declares `@bi/web` as a workspace dependency so that a filtered install brings them.
- `@/` means two folders: `@/design/...` is the web app's, everything else under `@/` is this app's `src`. `vite.config.ts` and `tsconfig.app.json` say so in the same order.

## What the tablet keeps

In the browser's local storage:

- the tablet's sign-in (kept by the Supabase client, as in the web app);
- which venue and register it stands at;
- who is logged in: the person's id and name, and the **staff session token**.

A PIN is typed, sent once and never kept. The token is the server's: it ends on log-out, when the person's PIN is changed, or after 16 hours, and the tablet checks it against the server when it starts. Signing the tablet out, or signing in as a different account, clears all of it.

The list of names to tap comes from `GET /v1/business-units/:unitId/staff-names`, which returns an id and a name for each person and nothing else.

**The account a tablet signs in with should hold the role `till-device` at its venue** (ADR 0026): it may read the price list, the names and the registers and do a register's work there, and nothing else in the organisation. The seed makes one, the address in the root `.env` with `+till` before the `@`, for Caffe bar Centar. An owner's account works too, and is a way into everything for whoever holds the tablet.

## How it is put together

There are no addresses and no router. `src/app/App.tsx` asks four things in turn and shows the screen for the first "no": is the tablet signed in, does it know its venue and register, is someone logged in, does the register have an open shift.

- `src/screens` - one file per screen. `Counter.tsx` holds the till at work and is where every failure is reported, so two answers are handled in one place: the log-in has ended (back to the PIN) and the shift is closed (back to counting in).
- `src/data/api.ts` - every request the app makes, one function each. `errors.ts` turns the server's codes into a sentence for the person; a code is never shown.
- `src/domain` - the ticket and the cash keypad, as pure functions with tests. Amounts are whole minor units everywhere; nothing is computed in floating point.
- `src/state/device.ts` - what the tablet remembers.
- `src/text.ts` - every word on screen, in Croatian (the owner's app is English; the till is used by a venue's staff). No screen holds a word of its own, labels for screen readers included. The top of the file says how sentences are built so that a name put into them needs no case ending. A second language is a second file like it.

Rules worth knowing before changing a screen:

- **The total on the sale screen is for the person; the receipt is the truth.** The server reads prices itself. Do not send an amount with a sale.
- **A sale is sent with one id until it succeeds.** A ticket gets a `clientRequestId` when it starts and keeps it through every attempt, so a retry after a dropped connection returns the one receipt and charges nothing twice. A new id is made only after a receipt came back.
- **The ticket lives in `Counter.tsx`, not on the sale screen**, so a look at the receipts or a cash movement in the middle of a sale does not lose it, and "Ring up again" can fill it.
- **Nothing is edited or deleted, here or on the server.** A cancelled receipt stays and a second receipt takes it back; a cash movement taken back stays and a second record reverses it. The screens show each pair as what a person would call it: a cancelled sale and its cancellation, one movement that was taken back.
- **A cancellation and a taking-back keep one id from the moment their screen opens.** A cash movement keeps its id through retries of the same thing and gets a new one when what is entered changes: changed, it is a different movement.
- **Receipts and cash movements are never shown from memory.** Each list is read again when it is opened and shows that it is loading until the answer is in; a single receipt is not kept at all. A receipt cancelled a moment ago must not look as it did before.
- **What is on a table is the server's.** It is read when the table is opened and replaced by the server's answer after every change; nothing of it is kept. The amounts are the server's too: a tab stores what was ordered, and its totals are today's prices worked out on reading. The tablet adds none up.
- **A round is only on the tablet until it is sent.** So a table cannot be left or charged while a round is waiting: it is put on the table or thrown away first. A round keeps one id until the server has answered.
- **Paying a table names the version of the tab on screen.** If a colleague has added to the table from another tablet, the server refuses; the refusal is shown and the table read again before anything else. One request id per version, so a retry is the same payment.
- **The wording of the three cash choices is deliberate** (`text.cash.kinds`, agreed with the user on 2026-12-08). A payout counts as a cost of the venue in the owner's overview and cash to the safe does not, so the hint under "Take cash to the safe" says that it is also for cash the owner takes.

## Tools

The same as `apps/web`, so the shared files compile the same way in both: TypeScript 7, Vitest 5, oxlint, no semicolons. Biome skips this folder.

```bash
pnpm --filter @bi/till-app typecheck   # also compiles the files read from apps/web
pnpm --filter @bi/till-app lint
pnpm --filter @bi/till-app test
pnpm --filter @bi/till-app build
```

The root `pnpm lint`, `typecheck`, `test` and `build` include all four.

The unit tests cover the ticket (and filling it from a receipt), the keypad, cash movements as the screens show them, paging and the error sentences. The screens themselves were checked by a headless browser working a whole day at the till against the real API (2026-12-08, 26 steps); that run is not in CI (see the backlog).
