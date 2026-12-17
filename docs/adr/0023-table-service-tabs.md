# ADR 0023: Table service: tabs, and how a tab becomes a receipt

**Status:** Accepted
**Date:** 2026-12-09

## Context

The till sells over the counter: a ticket is rung up and paid at once. Most Croatian cafes and every restaurant also serve tables, where a guest orders several times and pays at the end. ADR 0018 named `table-service` as a capability of its own. This ADR decides what it holds and how it meets the till. The field-level model is in `docs/modules/table-service.md`.

Two things about the till shape the answer:

- **A receipt is immutable and issued in one transaction** with its number and its ledger entry (ADR 0022). Whatever a table has had must become a receipt at one moment, whole.
- **The till reads prices itself and takes no amount from a client.** A second module that hands it amounts would be a second place where a price is decided.

## Decision

### 1. A module of its own

`table-service` is a switchable module that depends on `till`, `catalog` and `org`. It owns tables and tabs. A venue has it on or off: a kiosk bar sells through the till and has no tables.

The till is not changed to know about tables. A tab names the receipt that paid it; a receipt names no tab.

### 2. A tab is not a document of sale

A tab is a working record of the venue. It carries no number, is not fiscalized and posts nothing to the ledger. The receipt issued when the table pays is the only document of the sale.

**Nothing is handed to the guest before the receipt.** A printed pre-bill is a document in its own right, and what the Fiscalization Act (NN 89/2025) requires of one has not been checked; `docs/modules/till.md` already notes that it must at least carry »OVO NIJE FISKALIZIRANI RAČUN«. It is deferred together with printing. Until then the total a waiter tells a guest is read from the screen.

### 3. A tab stores what was ordered, never amounts

A tab line is an article and a quantity. The price and the tax rates are read when the receipt is issued, by the till, as for every sale. The total a tab shows is worked out from the price list each time the tab is read.

This keeps one rule for where a price comes from. The cost is that a price changed while a table is being served changes what that table pays. Nothing in the system changes prices on a schedule, so this happens only when someone edits the price list during service.

### 4. What was ordered is charged

An article must be on sale to be put on a tab. If it is taken off sale afterwards, it is still charged when the table pays, at the price it then has and with the rates of its tax class, active or not.

A direct sale refuses such an article, and should: the guest has not had it yet. A table has. The till's step that issues a receipt inside another module's transaction therefore takes one option, `offSaleArticles: 'charge'`, which no HTTP route of the till can set.

### 5. Nothing is deleted from a tab

Until a table pays, nothing fiscal exists, so the tab is where a sale can be made to disappear. Taking something off a tab is therefore a line of its own: it names the order line it takes from, who took it off and why. The application's database roles may insert tab lines and nothing else.

A tab from which everything was taken off becomes `emptied` and stays on record with its lines.

No screen shows removals to the owner yet. They are recorded from the first day so that the screen, when it comes, has a history.

### 6. Paying is one transaction, through `@bi/till-api`

`payTab` locks the table, checks the tab, asks the till to issue the receipt **in the same database transaction**, and marks the tab paid. Either the tab is paid and its receipt, number and ledger entry exist, or none of it does. Fiscalization follows after the commit, as after every sale.

For this the till gains a public interface, `ReceiptIssuing` in a new package `@bi/till-api`:

- `issueSaleInTx(tx, input)` issues a sale's receipt in the caller's open transaction. It is the step the till already ran inside `issueReceipt`. The till's contract with the ledger passes to the caller: the register's numbering lock is held until the caller's transaction ends, so the caller issues last.
- `fiscalizeAfterCommit(db, businessUnitId, receiptId)` is called once the caller has committed. It never throws; a fault is returned to be logged.

The till's error and input types for a sale move to `@bi/till-api`, the way the ledger's did (`@bi/financial-api`), and `@bi/till` re-exports them.

**Lock order.** Every write to a tab locks its table's row first. Payment then takes the register's numbering lock inside the till. A direct sale takes only the numbering lock. No path takes them in the other order.

### 7. The total a guest was told is the total charged

A tab has a version that rises with every change. Payment names the version the waiter saw; if the tab has changed since, it is refused and the waiter looks again. With several tablets in a venue this is the difference between charging a table for a round the guest was not told about and stopping to say so.

### 8. Safe to repeat

Each write carries a client request id. A repeated order or removal answers with the tab and writes nothing. A repeated payment answers with the receipt. A payment whose request id belongs to a receipt of another sale is refused: closing a tab against an unrelated receipt would lose the tab's sale.

### 9. Who may do what

Anyone logged in at the venue may put things on a tab and take them off; a tab does not belong to the waiter who opened it, because shifts change while tables are being served. Taking payment issues a receipt and so has the till's rules: the person needs an OIB, the register must be able to sell and have an open shift. The receipt carries the name of whoever took the payment.

Closing a till shift is not blocked by open tabs. A tab is no cash, and the afternoon's waiter takes over the morning's tables.

### 10. One table, one receipt

A table pays everything on its tab at once, in cash or by card (ADR 0022, decision 5).

*Amended 2026-12-09.* This first read "guests paying separately is the next slice". It is not: decided with the user the same day, a table gets one receipt, as Croatian venues do it, and the guests settle among themselves. Part of a tab cannot be paid, and that is a decision, not something left undone.

### 11. A table's outline and place on a plan (2026-12-17)

The frontend's Floor screen draws each table by a shape and a position. Both are now fields of a table (`shape`; `plan_x` and `plan_y`, whole percentages of the plan, nullable together), in table service's migration `0001_dining_table_floor_plan`.

- **Percentages, because the frontend's plan is drawn in them.** A plan has no size of its own; storing pixels or metres would need one.
- **A position is optional and means nothing to the rules of tables and tabs.** Tables existed before plans, and a venue without a Floor screen never needs one. A screen lays an area with an unplaced table out in rows.
- **The plan is the tables', not the area's.** No drawing, walls or dimensions are stored for an area. Nothing shows them.
- **Seatings are not part of it.** The frontend's Floor seats parties, holds tables for reservations and marks them to be reset. None of that is recorded; what a table has is a tab. The Floor shows which tables have one, read-only: rounds and payment stay on the till's tablet (ADR 0021, decision 6: the frontend's own rules keep order entry out of it).

## Alternatives considered

- **Tables and tabs inside the `till` module.** Rejected. It saves a package and the public interface, and it makes every venue with a till carry tables. ADR 0018 exists so that a capability can be off.
- **Pay in two steps: freeze the tab, call `issueReceipt`, then mark the tab paid.** Rejected. It needs no change to the till, but leaves a state, frozen and unpaid, that a crash can strand, and makes "is this tab paid" a question with three answers.
- **Store the price on the tab line when it is ordered.** Rejected. The till would have to accept amounts from another module, and the tax rates would still have to be those of the day of the sale. See decision 3 for what this gives up.
- **Delete a line that was entered by mistake.** Rejected; decision 5.
- **A tab of its own without a table.** Not rejected, deferred: a name at the bar is a real case, and nothing here stands in its way.

## Consequences

- A new module, `table-service`, with its own migrations journal, and a new package, `@bi/till-api`.
- The till's sale step is reachable by another module. Its rules are unchanged but for the one option of decision 4.
- A venue's sales through tables are ordinary receipts: they are in the shift's totals, the trading day, sales by article and the owner's overview with no further work.
- What a table spent, how long it sat and what was taken off its tab can be read later by joining tabs to receipts. Nothing reads them yet.
- The presets for `cafe` and `restaurant` gain `table-service`. A venue created before does not gain it by itself (ADR 0018); the organization seed switches it on for the demo venues.
