# Module: till

The prose model for the `till` module. Code implements this document; when they disagree, one is wrong. The rules behind it, with the articles of law they follow, are in ADR 0022.

`till` is a switchable module (ADR 0018): it is on or off per business unit. It depends on `catalog` (what is sold), `org` (where, and by whom) and `financial` (tax classes, cash registers, the ledger).

**Status.** Written 2026-12-07, before the code. The groundwork in other modules (a cause for ledger entries, the time zone of a business unit, staff sessions, the period closing rule) is built first; the module itself follows.

## Purpose

`till` rings up articles for a business unit and issues receipts. A receipt is the record of a sale: what was sold, for how much, with which taxes inside the price, who rang it up, how it was paid. Issuing one posts the sale to the ledger in the same step, which is what puts the venue into the owner's overview (ADR 0017).

It is a capability, not a kind of business. A cafe, a restaurant, a night club and a hotel's bar all sell through it.

## Entity overview

- **TillSettings** - per business unit: the ledger accounts a sale posts to.
- **TillRegister** - a cash register the business unit sells from.
- **Receipt** - one sale, with its lines and its tax breakdown.
- **Fiscal record** - on the receipt: what fiscalization has done with it.

## Decisions that shape the model (2026-12-07)

- **Staff log in once and stay logged in until they log out.** A sale names the staff session it is rung up in; the PIN is not sent with every sale. The session belongs to `org` (see `docs/modules/org.md`, "StaffSession").
- **Receipt numbers run per cash register, without gaps, and restart at 1 each calendar year.** A register's first number of a year can be set to something else before it issues its first receipt of that year, for a venue that switches tills during a year.
- **Tax is calculated per receipt and per combination of rates,** not per line.
- **One set of ledger accounts per business unit:** revenue, VAT, consumption tax, card payments. Cash goes to the register's own account.
- **One payment method per receipt:** cash or card.
- **A sale's ledger entry is dated with the business unit's business day.** The receipt itself carries the real time of issue.
- **A sale is saved first and fiscalized after.** A fault in fiscalization never stops a receipt from being issued.
- **Fiscalization is simulated for now,** and every receipt it handles says so.
- **A staff member needs an OIB to ring up a sale.**
- **Prices and tax rates are read on the server and copied onto the receipt.** The client sends articles and quantities, never amounts.

---

## TillSettings

**Purpose.** Where a business unit's sales go in the ledger. One row per business unit. Without it the unit cannot sell.

**Fields.**

- `business_unit_id` - the unit. One row per unit.
- `legal_entity_id` - the unit's legal entity; stored so that the accounts can be required to belong to it.
- `revenue_account_id` - the net amount of every sale is credited here.
- `vat_account_id` - VAT inside the prices is credited here.
- `consumption_tax_account_id` - consumption tax inside the prices is credited here.
- `card_receivables_account_id` - a sale paid by card is debited here: money the card acquirer owes.
- `metadata`, `created_at`, `updated_at`.

**Invariants.**

- All four accounts belong to the unit's legal entity. The database enforces it with composite foreign keys.
- Each account is active and postable when it is set. Whether it still is, the ledger checks at every posting.
- The row is never deleted. Accounts are changed by an edit, which decides where sales go from then on; entries already posted keep their accounts.

**Why not accounts per tax class or per article group.** The owner's breakdown by article group and hour comes from the receipt lines, not from the ledger, and one VAT account and one consumption tax account are what the seeded chart has. An accountant who wants VAT split by rate gets it from the receipt tax lines. Accounts per rate can be added when someone needs them in the ledger itself.

## TillRegister

**Purpose.** Says that a business unit sells from a cash register (`CashRegister` in the financial core, which carries the fiscal identity: its code and its premises' code are the second and third part of a receipt number). A cafe has one; a night club has several.

**Fields.**

- `id` - UUID. `TillRegisterId` in `@bi/core`.
- `business_unit_id`, `legal_entity_id`.
- `cash_register_id` - the register. A register serves one business unit: the same register cannot be attached twice.
- `is_active`, `deactivated_at` - lifecycle per ADR 0009.
- `metadata`, `created_at`, `updated_at`.

**Invariants.**

- The cash register belongs to the business unit's legal entity (composite foreign keys on both sides).
- A cash register is attached to at most one business unit, counting deactivated attachments. Moving a register to another venue is a new register in the financial core, because its receipts carry its code.
- To sell from it, the register must be active here and in the financial core, its premises must be active, and it must have a linked ledger account (that is where cash goes).

**The first number of a year** is kept per register and year (`till_register_years`): `first_number`, 1 unless set. It can be set only while the register has issued no receipt in that year.

## Receipt

**Purpose.** One sale. Issued once, never edited. A mistake is corrected by cancelling it with a receipt of its own (not built yet).

**Fields.**

- `id` - UUID. `ReceiptId` in `@bi/core`.
- `business_unit_id`, `legal_entity_id`.
- `till_register_id`, `cash_register_id` - where it was issued.
- `premises_code`, `register_code` - copied from the financial core at issue.
- `number_year`, `number` - the calendar year of the issue time in the unit's time zone, and the numeric part of the receipt number. The receipt number as printed is `number/premises_code/register_code`.
- `issued_at` - the real moment of issue, from the server's clock.
- `business_date` - the business unit's business day that moment falls in.
- `staff_member_id`, `operator_name`, `operator_oib` - who rang it up; name and OIB copied at issue. The name is the operator's mark on the receipt; the OIB goes to the tax authority and is not printed.
- `payment_method` - `cash` or `card`.
- `currency`, `total` - what the guest pays, tax included.
- `total_net`, `total_vat`, `total_consumption_tax` - the three always add up to `total`.
- `client_request_id` - an id the client makes up for each sale it sends.
- `transaction_id` - the ledger entry.
- Fiscal record: `fiscal_status` (`pending`, `fiscalized`), `fiscal_mode` (`simulated`; later `test`, `production`), `zki`, `jir`, `fiscalized_at`, `fiscal_attempts`, `fiscal_last_error`.
- `created_at`.

**Lines** (`receipt_lines`): `line_number`, `article_id`, `article_name` and `article_group_name` (copied; the group may be absent), `quantity` (a whole number, at least 1), `unit_price` (tax included), `line_total`, `tax_class_id`, `vat_rate_bp`, `consumption_tax_rate_bp` (copied).

**Tax lines** (`receipt_taxes`): one per combination of VAT rate and consumption tax rate that occurs on the receipt: `vat_rate_bp`, `consumption_tax_rate_bp`, `gross`, `net`, `vat`, `consumption_tax`.

**Invariants.**

- A receipt, its lines and its tax lines are immutable. Only the fiscal record changes after issue. There is no delete.
- `(cash_register_id, number_year, number)` is unique, and the numbers of a register in a year have no gaps.
- `(business_unit_id, client_request_id)` is unique: the same request sent twice yields one receipt.
- `total` is the sum of the line totals and of the tax lines' `gross`; for each tax line `net + vat + consumption_tax = gross`.
- `total` is greater than zero.
- The receipt's currency is the cash register's, and every article on it is priced in that currency.
- Every receipt has exactly one ledger entry, and that entry names the receipt as its cause.

### Issuing a receipt

Given a business unit, a staff session, a till register, a payment method, lines (article and quantity) and a client request id:

1. **Who.** The staff session must be valid for this business unit (`org` decides). The staff member must have an OIB.
2. **Repeat.** If a receipt with this client request id already exists for the unit, it is returned as it is. Nothing else happens.
3. **Where.** The unit is active, has till settings, and the register is usable (see TillRegister).
4. **What.** Every article belongs to the unit and is active; its tax class is active; its price is in the register's currency. Each quantity is a whole number of at least 1. The same article may appear on several lines.
5. **Amounts.** A line's total is its price times its quantity. Lines are grouped by their pair of rates; each group's gross amount is split once with `splitTaxInclusive` (ADR 0020). The receipt's totals are the sums over the groups. A total of zero is refused.
6. **Time.** `issued_at` is the server's clock. `business_date` comes from the unit's time zone and the hour its business day starts. `number_year` is the calendar year of `issued_at` in that time zone.
7. **Number.** The next number of the register in that year: one more than its last, or the year's first number. Taken under a lock, inside the same transaction as everything below, so a failure leaves no gap.
8. **Store** the receipt, its lines and tax lines, with `fiscal_status = pending`.
9. **Post** to the ledger, dated `business_date`, with the receipt as the cause:
   - debit the full amount: the register's linked account for cash (the leg names the cash register), the card receivables account for card;
   - credit revenue with the net amount, the VAT account with the VAT, the consumption tax account with the consumption tax. A zero amount has no leg.
   - Every leg carries `org.unit_id`, `till.receipt_id` and `till.payment_method`.
10. **Commit.** Steps 2 to 9 are one database transaction. If the ledger refuses the entry, nothing is stored and no number is used.
11. **Fiscalize**, after the commit: compute the ZKI, send the receipt, store the JIR. If that fails the receipt stays `pending` and is sent again later; the sale is not undone and the guest gets their receipt (ADR 0022).

**What is refused, and how it reads.** Each of these is a distinct error: session not valid; staff member has no OIB; the till is not set up for this unit; register not usable (with the reason); an article is not found, not active, or priced in another currency (with the line); an article's tax class is not active; a quantity is not a whole number of at least 1; no lines; total is zero; the accounting period of the business day is closed. The last cannot happen in normal use: a period cannot be closed until two days after it ends (`docs/domain-model.md`, Period).

### Fiscalization

The till calls a fiscalization port (ADR 0017). It has one implementation so far, a simulator.

- **The simulator** checks the receipt against the rules the tax authority publishes as restrictive errors (a VAT rate outside the allowed set, consumption tax above 3 %, a receipt time in the future or more than 30 days old, an operator OIB that is not valid), and returns a JIR in the real format. Its ZKI has the real format but is not a signature, because there is no certificate.
- **Every receipt it handles is marked.** `fiscal_mode` is `simulated`, and anything that shows or prints such a receipt must show »OVO NIJE FISKALIZIRANI RAČUN«. That is the law's own wording for a document that is not a fiscalized receipt.
- **Which implementation runs is explicit configuration.** There is no fallback from a real client to the simulator.
- **A receipt left `pending`** is sent again with the mark for late delivery. The law allows two working days.

## What switching the module off does

Every till route for that business unit answers `403 module_not_enabled`, reads included. Receipts and their ledger entries stay. A receipt that is still `pending` is still fiscalized: that duty does not end with a switch.

## How till relates to other modules

- **catalog.** Articles and their groups are read at the sale and copied onto the lines. `till` cannot be on while `catalog` is off.
- **org.** The business unit (active, time zone, start of the business day) through `BusinessUnitLookup`; the staff session through `StaffSessionLookup`. Both from `@bi/org-api`.
- **financial.** Tax classes through `TaxClassLookup`; cash registers and premises through a lookup added with this module; the ledger through `LedgerPosting`. All from `@bi/financial-api`. `till` writes no financial table.

## HTTP

Under the business unit and behind the module guard, `/v1/business-units/:unitId/till/`:

- `GET`, `PUT settings` - the four accounts.
- `GET`, `POST registers`; `POST registers/:id/deactivate`, `/reactivate`; `PUT registers/:id/years/:year` - the first number of a year.
- `POST receipts` - issue. The staff session token travels in the header `x-staff-session`.
- `GET receipts`, `GET receipts/:id` - by issue time, newest first; filters by business date, register and staff member.

Amounts are integer minor units. A PIN never appears on a till route.

## Deferred

- Cancelling a receipt (a receipt with negative amounts, in the same number sequence) and changing its payment method.
- Shifts, the float, cash counts, the X and Z reports.
- Tips. The law requires them to be reported, as a message of their own tied to a fiscalized receipt.
- Tables and tabs, and the pre-bill, which must carry »OVO NIJE FISKALIZIRANI RAČUN«.
- Discounts, consumption on the house, receipts for a buyer with an OIB, packaging deposit.
- Printing, and the tablet app.
- Numbers that run per premises instead of per register.
- The official test environment and the real tax-authority client; resending `pending` receipts on a schedule; working without a connection.
