# Module: table-service

The prose model for the `table-service` module. Code implements this document; when they disagree, one is wrong. The decisions behind it are in ADR 0023.

`table-service` is a switchable module (ADR 0018): it is on or off per business unit. It depends on `till` (which issues the receipt when a table pays), `catalog` (what is ordered) and `org` (where, and by whom).

**Status.** Written 2026-12-09, before the code. Built the same day: areas, tables, tabs, paying through the till, and the floor. What is not built is under "Deferred".

## Purpose

A waiter serves a table through an evening and takes the money at the end. `table-service` remembers what the table has had until then. It holds the venue's tables, and for each table that is being served a **tab**: what was ordered and not yet paid.

A tab is not a document of sale. Nothing in it goes to the tax authority, nothing in it is in the ledger, and nothing of it is handed to the guest. When the table pays, the till issues a receipt for what the tab holds, and the receipt is the record of the sale.

It is a capability, not a kind of business. A cafe with a terrace, a restaurant and a night club with tables all use it; a kiosk bar has the till without it.

## Entity overview

- **DiningArea** - a part of the venue that holds tables: inside, the terrace.
- **DiningTable** - a table a guest sits at.
- **Tab** - what one table has ordered and not yet paid.
- **TabLine** - one thing put on a tab, or one thing taken off it.

The names follow the frontend, which calls them `DiningArea` and `DiningTable`.

## Decisions that shape the model (2026-12-09)

- **A tab stores what was ordered, never amounts.** Prices and tax rates are read when the receipt is issued, as for every sale. What a tab shows as its total is worked out from today's prices each time it is read.
- **What was ordered is charged.** An article taken off sale after it was put on a tab is still on the receipt, at the price it has then.
- **Nothing is ever deleted from a tab.** Taking something off is a second line that names the first, with who did it and why.
- **One open tab per table.**
- **Paying closes the tab and issues the receipt in one database transaction.** A tab is paid exactly when its receipt exists.
- **One table, one receipt.** A table pays everything on its tab at once, by one payment method. Guests who split a bill settle among themselves; the venue issues one receipt. This is how Croatian venues do it (the user, 2026-12-09), not a step left for later.
- **Anyone logged in at the venue may add to a tab and take off it.** Taking payment issues a receipt, so it has the till's rules: an OIB, a register that can sell, an open shift.
- **The till knows nothing about tables.** The tab names its receipt; the receipt does not name a tab.

---

## DiningArea

**Purpose.** Groups a venue's tables the way the staff think of them.

**Fields.**

- `id`, `tenant_id`.
- `business_unit_id` - the venue. Create-only.
- `name` - stored trimmed, 1 to 60 characters.
- `sort_order` - a whole number from 0; lower comes first.
- `is_active`, `deactivated_at`, `metadata`, `created_at`, `updated_at`.

**Invariants.**

- A name is used once in a business unit, ignoring letter case and counting deactivated areas.
- An area with an active table in it cannot be deactivated.

## DiningTable

**Purpose.** A table a guest sits at and a waiter serves.

**Fields.**

- `id`, `tenant_id`.
- `business_unit_id` - the venue. Create-only.
- `dining_area_id` - the area it stands in. Required; it can be changed.
- `label` - what the staff call it: "5", "T2". Stored trimmed, 1 to 20 characters.
- `seats` - how many people it seats, 1 to 99.
- `sort_order` - a whole number from 0; lower comes first within its area.
- `shape` - the table's outline on a floor plan: `round`, `square` or `rect`. `square` unless said otherwise.
- `position` - where the table's centre stands on its area's plan: `x` and `y`, each a whole number from 0 to 100, a percentage of the plan's width and height. That is the frontend's unit, so a plan looks the same on every screen size. Empty for a table nobody has placed.
- `is_active`, `deactivated_at`, `metadata`, `created_at`, `updated_at`.

**Invariants.**

- A position has both `x` and `y` or neither. The database enforces it, and the range.
- A table's area is an area of the same business unit. The database enforces it with a composite foreign key.
- A label is used once in a business unit, ignoring letter case and counting deactivated tables.
- A table is created in, and moved to, an active area only.
- A table with an open tab cannot be deactivated.

**The floor plan (2026-12-17).** An area's plan is its tables with their outlines and positions; the area itself has no drawing, no walls and no size. A position says nothing to the rules above: two tables may stand on one spot, and a table moved to another area keeps its position until someone changes it. A table without a position is still a table: it is served like any other, and a screen that draws a plan lays out, in rows, every area that has an unplaced table. Shape and position are set when a table is created or changed, by whoever may change the venue's tables; there is no screen for arranging a plan yet, so the seed and the API are how a plan is made.

## Tab

**Purpose.** What one table has ordered and not yet paid.

**Fields.**

- `id`, `tenant_id`, `business_unit_id`.
- `dining_table_id` - the table.
- `status` - `open`, `paid` or `emptied`.
- `version` - a whole number that rises by one with every line added to the tab. Whoever takes payment says which version they saw.
- `opened_at`, `opened_by_staff_member_id`, `opened_by_name` - when the first thing was put on it, and by whom. The name is copied.
- `closed_at`, `closed_by_staff_member_id`, `closed_by_name` - when it was paid or emptied, and by whom.
- `receipt_id` - the receipt it was paid with. Set exactly when the status is `paid`.
- `payment_client_request_id` - the id the client gave the payment request. Set exactly when the status is `paid`.
- `created_at`, `updated_at`.

There is no `is_active`: a tab has a status, like a Period (ADR 0015).

**Lifecycle.**

- A tab comes to exist when the first thing is put on a table that has none open. Nobody opens an empty tab.
- `open` → `paid` when the table pays.
- `open` → `emptied` when the last thing on it is taken off. A tab with nothing on it is not a tab; the table is free again.
- `paid` and `emptied` are final. What a table orders next goes on a new tab.

**Invariants.**

- A table has at most one open tab. The services hold the table's row locked while they look and write, and a unique index stands behind them.
- A tab is of the same business unit as its table.
- A receipt pays at most one tab.
- A closed tab does not change: the application's roles may update only the columns that closing sets, and only the services that close it do.

## TabLine

**Purpose.** One thing put on a tab, or one thing taken off it.

**Fields.**

- `id`, `tenant_id`, `business_unit_id`, `tab_id`.
- `line_number` - its place on the tab, counted from 1.
- `article_id` - what. An article of the same business unit.
- `quantity` - a whole number of pieces: positive on an order, negative on a removal. Never zero. At most 999 either way.
- `removes_line_id` - on a removal, the order line it takes from.
- `removal_reason` - on a removal, why. 1 to 200 characters.
- `added_at`, `added_by_staff_member_id`, `added_by_name` - when, and by whom. The name is copied.
- `client_request_id`, `request_position` - the id the client gave the request that wrote this line, and the line's place in that request.

**Invariants.**

- Lines are only ever inserted. The application's roles may not update or delete them.
- A removal names an order line of the same tab, has a reason, and takes off no more than is left of that line.
- An order has no `removes_line_id` and no reason.
- A request is written once: the pair of its id and a position is unique in a business unit.

**What is left of a line** is its quantity plus the removals that name it. **What is on a tab** is, per article, the sum of what is left of its lines.

---

## Putting something on a table

`addToTab` takes the business unit, the staff session, the table, the client's request id and lines of `{ articleId, quantity }`.

1. Who: a valid staff session at this venue. No OIB is needed.
2. Where: the business unit is active and the table belongs to it. The table's row is locked from here on.
3. Repeat: if lines with this request id exist in the unit, the answer is the tab they are on, with `repeated: true`, and nothing is written. Asked under the lock, so a copy of the request that is still running has finished first.
4. What: the table is active; at least one line and at most 100; every quantity from 1 to 999; every article exists in the unit and is **on sale**. An article that is not on sale cannot be ordered.
5. The table's open tab is looked up; if there is none, one is created.
6. The tab's version rises by one and the lines are written after the tab's last line.

## Taking something off

`removeFromTab` takes the business unit, the staff session, the table, the client's request id, an article, a quantity and a reason.

1. Who, where and repeat, as above. The table need not be active.
2. The table must have an open tab, and at least that many pieces of the article must be on it.
3. The pieces are taken from the article's order lines, newest first: one removal line per order line touched, each naming the line it takes from, all with the same reason.
4. The version rises by one. If nothing is left on the tab, it becomes `emptied`.

There is no way to take something off without a reason, and no way to undo a removal other than ordering the article again. Both are on record.

## Paying

`payTab` takes the business unit, the staff session, the tab, the tab's version as the client saw it, the till register, `cash` or `card`, and the client's request id.

In one database transaction:

1. Who: a valid staff session. The tab is found in the unit and its table's row is locked.
2. Repeat: a tab already `paid` by a request with this id answers with its receipt and `repeated: true`.
3. The tab must be `open` (`TabNotOpen`) and at the version the client saw (`TabChanged`). The second rule is what stops a waiter from charging a total the guest was not told: a colleague's round added in between sends them back to look.
4. What is on the tab becomes the lines of a sale: one per article, in the order the articles first appeared.
5. The till issues the receipt **in this transaction** (`ReceiptIssuing` in `@bi/till-api`), with every rule a sale has: an operator with an OIB, a register that can sell, an open shift, the number, the tax, the ledger entry. One rule differs: an article taken off sale since it was ordered is charged.
6. If the till answers that a receipt with this request id already exists, the id was used for another sale; the payment is refused (`ClientRequestIdAlreadyUsed`) and nothing is written.
7. The tab becomes `paid`, with the receipt, the request id, the moment and who took the payment.

After the commit the receipt is fiscalized, as after every sale. A fault there never undoes the payment.

A refusal by the till is passed on as it is (`ReceiptRefused`); nothing was written and the tab is still open.

**Locks.** Every write to a tab holds its table's row. Payment then takes the register's numbering lock inside the till. A direct sale takes only the second, so the two cannot wait on each other.

**A cancelled receipt does not reopen its tab.** The cancellation is the till's; the waiter rings the sale up again from the cancelled receipt, as for any sale.

## The floor

What the tablet shows to choose a table from: the venue's active areas, each with its active tables, each table with its open tab if it has one (since when, how many pieces, the total at today's prices). `readFloor` reads it and stores nothing.

A total is `Money`. A venue whose price list is in one currency has one total; the answer carries one per currency.

## What switching the module off does

Every table-service route for that business unit answers `403 module_not_enabled`, reads included. Tables and tabs stay. An open tab stays open and cannot be paid until the module is on again; the till still sells.

`table-service` cannot be on while `till` is off, and `till` cannot be switched off while `table-service` is on (ADR 0018).

## How table-service relates to other modules

- **till.** Issuing the receipt, through `ReceiptIssuing` from `@bi/till-api`. A tab's `receipt_id` is a foreign key to `app.receipts`. `table-service` writes no table of the till.
- **catalog.** Articles through `ArticleLookup` from `@bi/catalog-api`, when something is ordered and whenever a tab is shown. A line's `article_id` is a foreign key to `app.articles`.
- **org.** The business unit through `BusinessUnitLookup`, the staff session through `StaffSessionLookup`, both from `@bi/org-api`.
- **financial.** Nothing directly. The ledger entry of a paid tab is the till's.

## HTTP

Under `/v1/business-units/:unitId/table-service/`, behind the module guard.

- `GET`/`POST areas`, `PATCH areas/:id`, `POST areas/:id/{deactivate,reactivate}`.
- `GET`/`POST tables`, `PATCH tables/:id`, `POST tables/:id/{deactivate,reactivate}`. A table's `shape` and `position` (`{ x, y }`, or `null` to take it off the plan) are set on `POST` and `PATCH`; a shape that does not exist is `400 invalid_table_shape`, a position off the plan `400 invalid_table_position` with the coordinate's name.
- `GET floor` - areas, their tables with shape and position, and each table's open tab.
- `GET tables/:id/tab` - the table's open tab with what is on it, or `"tab": null`.
- `POST tables/:id/tab/lines` - put something on: `{ clientRequestId, lines: [{ articleId, quantity }] }`.
- `POST tables/:id/tab/removals` - take something off: `{ clientRequestId, articleId, quantity, reason }`.
- `POST tabs/:id/pay` - `{ version, tillRegisterId, paymentMethod, clientRequestId }`. Answers with the receipt, exactly as a sale does, and the tab's id.

The three writes read the staff session from `x-staff-session` and answer `403 staff_session_not_valid` without a valid one, never 401. A new write answers 201; a repeat answers 200 with `"repeated": true`. Amounts are integer minor units.

## Deferred

- Moving a tab to another table; joining two.
- A pre-bill handed to the guest. It needs printing, and what the Fiscalization Act asks of a document given before the receipt has not been checked.
- A tab without a table (a name at the bar).
- The number of guests at a table, and with it spend per guest.
- A screen for arranging the floor plan (dragging tables into place); seatings, reservations and the waiting list of the frontend's Floor screen.
- Any view of removals for the owner. They are recorded; nothing shows them yet.
- Courses, and sending an order to the kitchen or the bar.
- A discount on a tab, and a table on the house.
