# Module: till

The prose model for the `till` module. Code implements this document; when they disagree, one is wrong. The rules behind it, with the articles of law they follow, are in ADR 0022.

`till` is a switchable module (ADR 0018): it is on or off per business unit. It depends on `catalog` (what is sold), `org` (where, and by whom) and `financial` (tax classes, cash registers, the ledger).

**Status.** Written 2026-12-07, before the code. Built 2026-12-08: settings, registers, shifts, cash movements, issuing a receipt, cancelling a receipt, the fiscalization port with its simulator, and reading receipts. What is not built is under "Deferred".

## Purpose

`till` rings up articles for a business unit and issues receipts. A receipt is the record of a sale: what was sold, for how much, with which taxes inside the price, who rang it up, how it was paid. Issuing one posts the sale to the ledger in the same step, which is what puts the venue into the owner's overview (ADR 0017).

It is a capability, not a kind of business. A cafe, a restaurant, a night club and a hotel's bar all sell through it.

## Entity overview

- **TillSettings** - per business unit: the ledger accounts a sale posts to.
- **TillRegister** - a cash register the business unit sells from.
- **TillShift** - from counting the cash in a register's drawer in, to counting it out.
- **CashMovement** - cash put into or taken out of a drawer during a shift, without a sale.
- **Receipt** - one sale, with its lines and its tax breakdown; or the cancellation of one.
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
- `safe_account_id` - optional. Where cash taken out of a drawer goes and where cash brought into one comes from: the safe.
- `paid_out_account_id` - optional. What cash paid out of a drawer is booked to.
- `metadata`, `created_at`, `updated_at`.

**Invariants.**

- Every account belongs to the unit's legal entity. The database enforces it with composite foreign keys.
- The first four are required. The last two are for cash movements and may be left out; then the kinds of movement that need them are refused.
- Each account is active and postable when it is set. Whether it still is, the ledger checks at every posting.
- Each account is of the type its part needs: the revenue account is a `revenue` account, the two tax accounts are `liability` accounts, the card account is an `asset` account, the safe account is an `asset` account, the paid-out account is an `expense` account. This is what keeps the owner's overview right: it counts as revenue what is credited to revenue accounts and nothing else, so tax on a revenue account would be shown as takings, and revenue on any other account would not be shown at all.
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

**The first number of a year** is kept per register and year (`till_register_years`): `first_number`, 1 unless set, at most 1,000,000,000. It can be set, and set again, only while the register has issued no receipt in that year.

## TillShift

**Purpose.** The time a register's cash drawer is in someone's care: from the moment the cash in it is counted in, to the moment it is counted out. Every receipt of the register is issued in a shift, so that at the end the cash that should be in the drawer can be compared with the cash that is.

It is called a *till shift* here and in the code (`till_shifts`). A *shift* in the staff rota, who works when, is a different thing and belongs to another module.

The law does not know shifts: the Fiscalization Act has no rule on an opening float or a daily closing. This is our tool, as it is in every till. What the law does have is a limit on the cash that may stay in a till overnight (ADR 0022, "Shifts"); the count at closing is the number that rule needs.

**Fields.**

- `id` - UUID. `TillShiftId` in `@bi/core`.
- `business_unit_id`, `till_register_id` - the register it runs on.
- `currency` - the register's, copied when the shift is opened.
- `opened_at`, `opened_by_staff_member_id`, `opened_by_name` - when and by whom; the name is copied, like the operator's name on a receipt.
- `opening_float` - the cash in the drawer when the shift is opened, as counted by whoever opens it. Zero is allowed.
- `closed_at`, `closed_by_staff_member_id`, `closed_by_name` - set when the shift is closed.
- `expected_cash` - what should be in the drawer at closing: the float, plus cash sales, minus cash cancellations, plus cash brought in from the safe, minus cash taken to the safe, minus cash paid out.
- `counted_cash` - what was counted.
- `closing_note` - 1 to 500 characters. Required when the count differs from the expected amount.
- `created_at`.

There is no `is_active`: a shift is open until it is closed, and then closed for good.

**Invariants.**

- A register has at most one open shift.
- A receipt, sale or cancellation, is issued only while its register has an open shift, and records that shift. A receipt cannot be written into a closed shift. The database holds both.
- A closed shift does not change: it cannot be reopened, and its count cannot be corrected. The database refuses any update of a closed row.
- The difference, `counted_cash - expected_cash`, is not stored; it is the two numbers.
- A shift posts nothing to the ledger. The float and the count are records. A difference is shown, not booked.

**Operations.**

- **Open.** A logged-in staff member (an OIB is not needed for this) opens a shift on a register and gives the float. The unit's till must be set up and the register must be one a sale could be made from, so that a till that cannot sell says so at the start of the day and not at the first guest. Refused when the register already has an open shift.
- **Close.** A logged-in staff member, not necessarily the one who opened it, gives the counted cash. The expected amount is worked out at that moment and stored with the count. When the two differ, a note is required. Closing is always possible: it asks nothing of the register's state.
- **Totals.** For a shift, open or closed: how many sales and cancellations; the total by payment method; net amount and taxes, and the tax per pair of rates; the total per staff member; the cash movements per kind; the expected cash. For a closed shift these never change, because its receipts and movements cannot.

Opening and closing take the register's numbering lock, the one a sale takes, so a shift cannot be closed in the middle of a sale.

A shift is not closed by the clock. It stays open until someone closes it and may run past midnight; each receipt keeps its own business day.

**Not built.** Checking the cash maximum. Booking a difference to the ledger. Closing by the clock. A report for the whole day across registers. A blind count, where the person counting does not see the expected amount: it needs permissions per staff member.

## CashMovement

**Purpose.** Cash that goes into or out of a register's drawer during a shift without a sale: the owner takes the morning's cash to the safe, change is brought in, the window cleaner is paid from the drawer. Each is recorded when it happens, so that at closing the cash that should be in the drawer is the cash that should be there, and a difference means something.

The Act requires every payout of cash to a citizen to be recorded (ADR 0022, "Cash movements"). This is that record on our side.

**Kinds.**

- `to_safe` - cash taken out of the drawer to the safe or the bank. Also what the owner taking cash for himself is: it is not an expense of the venue.
- `from_safe` - cash brought into the drawer from the safe, such as change.
- `paid_out` - cash paid out of the drawer for something. It needs a description of what for.

**Fields.**

- `id` - UUID. `TillCashMovementId` in `@bi/core`.
- `business_unit_id`, `legal_entity_id`, `till_register_id`.
- `shift_id` - the till shift it happened in.
- `kind`.
- `currency`, `amount` - positive on a movement; negative on the record that reverses one.
- `description` - 1 to 500 characters. Required for `paid_out`.
- `occurred_at` - the server's clock.
- `staff_member_id`, `staff_name` - who recorded it; the name is copied.
- `client_request_id` - a UUID the client makes up, as for a sale.
- `transaction_id` - the ledger entry.
- `reverses_movement_id`, `reversal_reason` - on a reversal only: the movement it takes back, and why.
- `created_at`.

**Invariants.**

- A movement is recorded only while its register has an open shift, and belongs to that shift. The database refuses one for a closed shift.
- A movement is never edited or deleted; the application's roles can only insert. A wrong one is reversed by a second record: the same kind, the amount with the opposite sign, a reason. A movement is reversed at most once, a reversal cannot be reversed, and both are in the same shift.
- **Only a staff member holding `take-back-cash` can reverse a movement** (ADR 0026, decision 16; `StaffNotPermitted`). Recording one is open to everyone logged in.
- **A movement can be reversed only while its shift is still open.** Once the shift is closed, its count has been made against what was recorded; a correction then would change a closed shift's figures. What was wrong is explained in the closing note.
- `(business_unit_id, client_request_id)` is unique: the same request sent twice records one movement.
- Every movement has exactly one ledger entry; a reversal's entry is the reversal of the entry it takes back.

**The ledger.** Posted in the same transaction, dated with the business day, with the receipt-like cause `module_document` (module `till`, the movement's id). The drawer's side is always the register's linked account, and that leg names the register.

- `to_safe`: debit the safe account, credit the register.
- `from_safe`: debit the register, credit the safe account.
- `paid_out`: debit the paid-out account, credit the register.

The safe account and the paid-out account are in the till's settings. A kind whose account is not set is refused.

**What the owner sees.** The paid-out account is an expense account, so a payout shows in the owner's overview as an expense of that venue on that day. Moving cash to or from the safe is between two asset accounts and changes nothing there. That is why cash the owner takes for himself must be recorded as `to_safe`: recorded as `paid_out` it would show as a cost.

**Operations.** Anyone logged in at the till may record a movement or reverse one; an OIB is not needed. Both take the register's numbering lock, like a sale and like closing a shift, so a movement is either in a shift's count or refused.

**Not built.** A choice of expense category per payout (everything paid out goes to one account, for the accountant to sort); attaching the supplier's receipt; the limit of 700 EUR on cash paid to another business, which the till cannot check because it does not know who is paid; cash received that is not a sale; an owner's approval.

## Receipt

**Purpose.** One sale. Issued once, never edited. A mistake is corrected by cancelling it with a receipt of its own (a storno; see "Cancelling a receipt"), which is itself a row here: a receipt is either a `sale` or a `cancellation`.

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
- `total_net`, `total_vat`, `total_consumption_tax`, `total_pass_through` - the four always add up to `total`. The last is zero on every receipt of a sale over the counter; see "A receipt for another module's document".
- `source_module`, `source_id` - set together when the receipt was issued for another module's document: that module's key and the document's id.
- `buyer_name`, `buyer_address`, `buyer_oib` - set together when the receipt is issued to a business that asked for its name on it: its name (1 to 200 characters), its address (1 to 300, one line as it is written) and its OIB. Null on every other receipt. See "A receipt with a buyer".
- `client_request_id` - an id the client makes up for each sale or cancellation it sends. A UUID.
- `transaction_id` - the ledger entry.
- `shift_id` - the till shift it was issued in.
- `kind` - `sale` or `cancellation`.
- `cancels_receipt_id`, `cancellation_reason` - on a cancellation only: the receipt it cancels, and why (1 to 500 characters, required).
- Fiscal record: `fiscal_status` (`pending`, `fiscalized`), `fiscal_mode` (`simulated`; later `test`, `production`), `zki`, `jir`, `fiscalized_at`, `fiscal_attempts`, `fiscal_last_error`. `fiscal_mode` is set when the receipt is issued, from the fiscalization the server runs with, so that a receipt still `pending` already says what kind of receipt it is.
- `created_at`.

**Lines** (`receipt_lines`): `line_number`, `article_id`, `article_name` and `article_group_name` (copied; the group may be absent), `quantity` (a whole number from 1 to 9999), `unit_price` (tax included), `line_total`, `tax_class_id`, `vat_rate_bp`, `consumption_tax_rate_bp` (copied). On a receipt for another module's document `article_id` is empty and `article_name` is the module's description of the line. A pass-through line also has no tax class and rates of zero, and names in `pass_through_account_id` the liability account it is owed to.

**Tax lines** (`receipt_taxes`): one per combination of VAT rate and consumption tax rate that occurs on the receipt: `vat_rate_bp`, `consumption_tax_rate_bp`, `gross`, `net`, `vat`, `consumption_tax`.

**Invariants.**

- A receipt, its lines and its tax lines are immutable. Only the fiscal record changes after issue. There is no delete. The database holds this itself: the application's roles may insert into the three tables and update the fiscal columns of a receipt, nothing else.
- `(cash_register_id, number_year, number)` is unique, and the numbers of a register in a year have no gaps.
- `(business_unit_id, client_request_id)` is unique: the same request sent twice yields one receipt.
- `total` is the sum of the line totals. The tax lines' `gross` add up to `total` less `total_pass_through`, which is the sum of the pass-through lines; for each tax line `net + vat + consumption_tax = gross`. A receipt has at least one line, and at least one tax line unless everything on it is a pass-through amount. The database checks all of this itself when the transaction commits.
- A sale's `total` is greater than zero and its quantities are positive. A cancellation's `total` is less than zero and its quantities are negative.
- The receipt's currency is the cash register's, and every article on it is priced in that currency.
- Every receipt has exactly one ledger entry. A sale's entry names the receipt as its cause. A cancellation's entry is the reversal of the entry of the receipt it cancels.
- A receipt is cancelled at most once, only a sale can be cancelled, and a cancellation is the exact negative of what it cancels: same lines, same tax lines, same payment method, amounts with the opposite sign.
- A cancellation is issued on the cash register that issued the receipt it cancels.
- A receipt has a buyer's name, address and OIB, or none of the three. A cancellation has exactly the buyer of the receipt it cancels.

### Issuing a receipt

Given a business unit, a staff session, a till register, a payment method, lines (article and quantity) and a client request id:

1. **Who.** The staff session must be valid for this business unit (`org` decides). The staff member must have an OIB.
2. **Repeat.** If a receipt with this client request id already exists for the unit, it is returned as it is. Nothing else happens.
3. **Where.** The unit is active, has till settings, and the register is usable (see TillRegister).
4. **What.** Every article belongs to the unit and is active; its tax class is active; its price is in the register's currency. Each quantity is a whole number from 1 to 9999. The same article may appear on several lines.
5. **Amounts.** A line's total is its price times its quantity. Lines are grouped by their pair of rates; each group's gross amount is split once with `splitTaxInclusive` (ADR 0020). The receipt's totals are the sums over the groups. A total of zero is refused.
6. **Lock.** The register's numbering lock is taken, and held until the transaction ends. Everything above happens before it, so a sale holds the lock only for the steps below. A copy of the same request that was issued while this one waited is found here and returned (step 2 again). Then the register's open shift is looked up; without one the sale is refused. The receipt records that shift.
7. **Time.** `issued_at` is the server's clock, read while the lock is held: on one register a higher number never carries an earlier time. `business_date` comes from the unit's time zone and the hour its business day starts. `number_year` is the calendar year of `issued_at` in that time zone.
8. **Number.** The next number of the register in that year: one more than its last, or the year's first number. Because it is read under the lock and stored in the same transaction, a failure leaves no gap.
9. **Post** to the ledger, dated `business_date`, with the receipt as the cause:
   - debit the full amount: the register's linked account for cash (the leg names the cash register), the card receivables account for card;
   - credit revenue with the net amount, the VAT account with the VAT, the consumption tax account with the consumption tax. A zero amount has no leg.
   - Every leg carries `org.unit_id`, `till.receipt_id` and `till.payment_method`.
10. **Store** the receipt, its lines and tax lines, with `fiscal_status = pending`, and **commit**. Steps 2 to 10 are one database transaction. If the ledger refuses the entry, nothing is stored and no number is used. (The entry is posted before the receipt row is written because the row names the entry; the receipt's id is asked of the database first, because the entry names the receipt.)
11. **Fiscalize**, after the commit: compute the ZKI, send the receipt, store the JIR. If that fails the receipt stays `pending` and is sent again later; the sale is not undone and the guest gets their receipt (ADR 0022).

**What is refused, and how it reads.** Each of these is a distinct error: session not valid; staff member has no OIB; the till is not set up for this unit; register not usable (with the reason); an article is not found, not active, or priced in another currency (with the line); an article's tax class is not active; a quantity is not a whole number from 1 to 9999; no lines; total is zero; the register has no open shift; the accounting period of the business day is closed; the ledger refused the entry for another reason. The period cannot be closed in normal use: a period cannot be closed until two days after it ends (`docs/domain-model.md`, Period). The last means the till's setup no longer fits the ledger, for example an account of the settings was deactivated since.

### Cancelling a receipt

A receipt is never edited (the law treats software that can change an issued receipt as a means of avoiding fiscalization). What was rung up wrongly is cancelled: a second receipt takes the first one back. The law calls for nothing more than that the cancellation is issued like any receipt and may carry negative amounts (ADR 0022, "Cancelling a receipt").

Given a business unit, a staff session, the receipt to cancel, a reason and a client request id:

1. **Who.** As for a sale: a valid staff session, and a staff member with an OIB. **The staff member must hold `cancel-receipts`** (ADR 0026, decision 16; `StaffNotPermitted` otherwise). This is checked in the step itself, so it holds for a hotel invoice cancelled through accommodation too. The cancellation carries the name and OIB of the person who cancelled, not of the person who sold.
2. **Repeat.** A request with a client request id the unit has seen returns the cancellation issued for it. If that id belongs to some other receipt, the request is refused.
3. **What.** The receipt exists in this unit, is a sale, and has not been cancelled. A receipt still `pending` at fiscalization can be cancelled like any other.
4. **Where.** On the register that issued it. That register must be active here and in the financial core, and its premises active. A linked account is not asked for: the ledger entry is a reversal and uses the accounts of the original.
5. **Lock, time, number.** As for a sale: the register's numbering lock, then the clock, then the next number of the same sequence. "Not cancelled yet" is checked again under the lock, so two cancellations of one receipt cannot both pass. The register must have an open shift, as for a sale; the cancellation belongs to that shift, not to the shift of the sale, because that is the drawer the money leaves now.
6. **Reverse** the receipt's ledger entry (`reverseTransaction`), dated with the business day of the cancellation, with the reason. The sale's day keeps its figures; the cancellation's day is reduced by them.
7. **Store** the cancellation and commit: the lines and tax lines of the original with every quantity and amount negated, copied from the original and not read again from the catalog. One transaction with the steps above; an error leaves nothing behind and uses no number.
8. **Fiscalize** after the commit, as for a sale.

There is no time limit: a receipt can be cancelled on a later day. A cancellation cannot be cancelled; if one was made by mistake, the sale is rung up again.

**Not built:** taking back part of a receipt, cancelling from another register, an owner's approval before a cancellation (a staff permission says who may; nobody approves), and changing the payment method without a cancellation (the rulebook has a message of its own for that, on the day of issue only).

### A receipt for another module's document

A module that depends on the till can have a receipt issued for a document of its own: `accommodation` for a guest's bill (ADR 0022, "Receipts for another module's document"; ADR 0025). It is the same receipt in every way but three.

- **Its lines are given by the module**, in order: a description, a quantity from 1 to 9999, a price for one with tax in it, and a tax class of the unit's company. The till reads the class's rates and copies them, active or not: what the guest has had is charged.
- **A line can be a pass-through amount**: a description, a quantity, an amount for one, and an account. It is neither revenue nor a base for VAT. The account must be an active, postable liability account of the unit's company.
- **It names its document**: the module's key and the document's id. A document has one receipt; a second request for it is refused.

Steps 1 to 3 and 6 to 10 of "Issuing a receipt" are unchanged: a staff session with an OIB, a set-up till, a usable register with an open shift, the number under the lock, the ledger entry, the rows. In step 5 the taxed lines are grouped and split as always, and the pass-through lines are added up beside them. In step 9 the entry gains a credit per pass-through account.

It is called inside the module's own transaction and must be called last, like a tab's payment. Fiscalization follows the module's commit.

**Cancelling it.** The till's own cancellation refuses a receipt that names another module's document (`ReceiptOwnedByModule`): only that module may ask. It asks through `ReceiptIssuing.cancelDocumentInTx`, in its own transaction, naming its key and the receipt; the till then cancels by every step of "Cancelling a receipt", and the module records what it must beside it. Like the other two calls it must be made last, and it writes nothing when it refuses. A pass-through line is negated like any other, and the reversal debits its amount back to its account. The cancellation names no document. A module that names itself for a receipt issued for no document has a bug, and the till throws.

### A receipt with a buyer

A receipt can be issued in the name of a business: a company whose employee stayed at a hotel and that wants the invoice for its books (ADR 0022, "A receipt with a buyer", with what the Fiscalization Act says: a supply to a business is an e-invoice unless it is paid by cash or card and a receipt goes out with the buyer's OIB).

- **The buyer is a name, an address and an OIB**, given by the module that asks for the receipt, all three or none. The OIB is a Croatian OIB and is checked before it reaches the till; a name or an address that is empty or too long is a bug of the calling module and throws.
- **It is stored on the receipt and never changes.** Nothing else here knows the buyer: there is no register of companies.
- **Cash above 700.00 EUR is refused** (`BusinessCashLimitExceeded`, with the limit and the total), before a number is taken or anything is written: one business may pay another at most that much in cash for one receipt. Asked of a receipt in euros only.
- **The OIB is sent with the receipt's fiscalization** (`FiscalizationRequest.recipientOib`).
- **A cancellation carries the same buyer**, copied from the receipt it cancels; the database refuses any other. The cash limit is not asked of a cancellation.
- Only `issueDocumentInTx` takes a buyer for now. A sale over the counter has none.
- A buyer's OIB can be a person's (a sole trader): never log it.

### A receipt as printed

A receipt is read with its **issuer**: the company's name and OIB, and the name and address of the business premises its register is in. The receipt itself stores the company's id and the premises' and the register's codes as they were when it was issued; the names and the address are read from the financial core when the receipt is read, as they are then. ADR 0022, "Printing a receipt", says why, and what that costs: a receipt printed again after a company was renamed or its premises moved would carry the new words. They are to be stored on the receipt before a real one is issued.

Printing is the reader's own matter. The till numbers nothing, counts nothing and writes nothing when a receipt is printed, and has no notion of a copy: a receipt's lines cannot change, so every print is the same receipt. What a printed page must carry, and the sentence a simulated receipt must show, are in ADR 0022.

Only the read of one receipt carries the issuer; the listing does not.

### Fiscalization

The till calls a fiscalization port (ADR 0017). It has one implementation so far, a simulator.

- **The simulator** checks the receipt against the rules the tax authority publishes as restrictive errors (a VAT rate other than 0, 5, 13 or 25 %, consumption tax above 3 %, a receipt time in the future or more than 30 days old), and returns a JIR in the real format. Its ZKI has the real format but is not a signature, because there is no certificate. It does not check the OIBs: in our code a value of the type `Oib` has already passed the checksum. Its refusals carry the simulator's own codes, not the tax authority's error numbers.
- **An attempt has one of three outcomes.** Accepted: the receipt becomes `fiscalized` with its ZKI and JIR. Rejected (refused for what it contains) or unavailable (no answer): the receipt stays `pending`, the attempt is counted and the reason is kept in `fiscal_last_error`.
- **Every receipt it handles is marked.** `fiscal_mode` is `simulated`, and anything that shows or prints such a receipt must show »OVO NIJE FISKALIZIRANI RAČUN«. That is the law's own wording for a document that is not a fiscalized receipt.
- **Which implementation runs is explicit configuration** (`BI_FISCALIZATION_MODE`). There is no fallback from a real client to the simulator: an unknown value stops the server from starting, and in production so does a missing one.
- **A receipt left `pending`** is sent again with the mark for late delivery. The law allows two working days.

## Findings

`readTillFindings(tx, deps, businessUnitId)` gives what of a venue's till needs attention, for the group's exceptions (docs/architecture.md, "Exceptions"). Stores nothing.

- **Receipts not fiscalized**: how many receipts are `pending`, and when the oldest was issued.
- **Shifts left open**: every open shift whose business day (`businessDateOf` of its opening, in the venue's time zone and day start) is before the venue's current business day, with its register.
- **Cash differences**: every shift closed in the last seven days whose counted cash differs from the expected, with the difference (counted less expected) and its register.

## The trading day

**Purpose.** What a venue has sold so far today, hour by hour, beside the same weekday a week earlier. It is what the cafe's Today screen shows. It is a reading of receipts; nothing is stored for it.

**Which day.** "Today" is the business unit's current business day: the business date of the server's clock in the unit's time zone, with the unit's start hour. The day it is compared with is the business date seven days earlier. Receipts belong to the business date written on them when they were issued.

**What is counted.** Per day and per hour:

- **Sales**: the receipts' totals without tax (`total_net`: without VAT and without consumption tax). A cancellation counts with its negative amount on the day and in the hour it was made, not on the day of the sale it takes back. This is the rule the ledger and the owner's overview follow, so the day's sales here are the day's revenue there.
- **Transactions**: sales issued, less cancellations issued. A sale rung up and cancelled within the day therefore counts as none.
- **Items**: the pieces on the lines of those receipts; a cancellation's pieces are negative. A pass-through line is not an item: a guest's tourist tax is not something sold.

Gross takings, tax, and the split by payment method are not part of it; a shift's totals have those.

**Hours.** An hour is the local clock hour in the unit's time zone in which the receipt was issued. The hours of a business day run from its start hour around the clock. The answer lists them from the first hour in which either day has a figure to the later of the current hour and the last hour with a figure; a day without receipts on either side has no hours. An hour of today that has not begun is marked as not reached.

**"So far" on the earlier day.** The comparison is fair only up to the same time of day. The earlier day's figures "so far" are its receipts issued up to the same local clock time, seven calendar days before now. Its figure for the whole day is given beside it. Local clock time, so a week with a daylight-saving change in it still compares 14:05 with 14:05.

**Currency.** Receipts carry their register's currency. The figures are given per currency; a venue normally has one, and one without receipts on either day has none.

**No targets.** The screen can show a sales target for the day. Nothing in the system holds targets yet, so the answer has none.

## Sales by article

**Purpose.** What was sold of each article over a range of business days. It is what the Menu screen shows beside the price list. Like the trading day, it is a reading of receipts.

**What is counted.** For every article with a line on a receipt whose business date is in the range, both ends included:

- **Pieces**: the quantities on its lines. A cancellation's lines are negative, on the business day of the cancellation.
- **Sales**: what its lines add up to, without tax. A line holds a price with tax in it, and the tax of a receipt is worked out per pair of rates, not per line. So here too: an article's line totals are added up per pair of rates and each sum is split once, by the rule of ADR 0020. An article's figure can therefore differ by a cent from what its share of each receipt's own net total would add up to; over all articles the difference stays within a cent per article and pair of rates.

An article is named by its id. Its name and group are whatever the catalog says now; what a receipt printed stays on the receipt. An article that was sold and later deactivated still has its sales.

**Range.** Given by the caller as two business dates, at most 366 days. The day that is still trading is the caller's to leave out or keep.

A line that is no article is left out: a receipt for another module's document has lines the module described, and they belong to no article.

## Sales over time

**Purpose.** A venue's sales day by day and hour by hour over a range of business days. It is what the Analytics screen shows: a period against the one before, its parts of the day, and when in the week sales happen. Like the trading day, it is a reading of receipts.

**What is counted.** For every receipt whose business date is in the range, both ends included, by the rules of the trading day:

- per business date: **sales** (the receipts' `total_net`), **transactions** (sales issued less cancellations issued) and **items** (pieces on lines that are no pass-through);
- per business date and hour: the same three. The hour is the local clock hour in the unit's time zone in which the receipt was issued.

A cancellation counts with its negative amount on the day and in the hour it was made. Sales are taken from the receipts' own net totals, so a day's sales here are that day's sales on Today and in the owner's overview; nothing is split again. Sales by article group are not part of it: they are the sales by article added up, and can differ from these by a cent per article and pair of rates (see "Sales by article").

**Range.** Given by the caller as two business dates, at most 366 days. A date without receipts has no entry. Figures are per currency.

## What switching the module off does

Every till route for that business unit answers `403 module_not_enabled`, reads included. Receipts and their ledger entries stay. A receipt that is still `pending` is still fiscalized: that duty does not end with a switch.

## How till relates to other modules

- **catalog.** Articles and their groups are read at the sale and copied onto the lines. `till` cannot be on while `catalog` is off.
- **org.** The business unit (active, time zone, start of the business day) through `BusinessUnitLookup`; the staff session through `StaffSessionLookup`. Both from `@bi/org-api`.
- **table-service.** It depends on the till, never the other way round: the till knows nothing about tables. A table that pays has its receipt issued through `ReceiptIssuing` in `@bi/till-api`, which is the sale step of "Issuing a receipt" run inside table service's own transaction, followed by fiscalization after its commit. One rule differs there: an article taken off sale since it was ordered is charged (ADR 0023, decision 4).
- **accommodation.** Like table service, it depends on the till and the till knows nothing about it: a guest's bill is paid with a receipt issued for another module's document.
- **financial.** Tax classes through `TaxClassLookup`; cash registers and premises through a lookup added with this module; the ledger through `LedgerPosting`. All from `@bi/financial-api`. `till` writes no financial table.

## HTTP

Under the business unit and behind the module guard, `/v1/business-units/:unitId/till/`:

- `GET`, `PUT settings` - the four accounts, and optionally the safe and the paid-out account.
- `GET`, `POST registers`; `POST registers/:id/deactivate`, `/reactivate`; `PUT registers/:id/years/:year` - the first number of a year. A register comes with the cash register behind it and `canSell`.
- `POST receipts` - issue. The staff session token travels in the header `x-staff-session`. 201 for a new receipt, 200 with `"repeated": true` for a repeated request. A missing or invalid staff session is 403, never 401.
- `POST receipts/:id/cancel` - cancel, with `reason` and `clientRequestId`. Answers like a sale, with the cancellation.
- `GET receipts`, `GET receipts/:id` - by issue time, newest first; filters `businessDateFrom`, `businessDateTo`, `tillRegisterId`, `staffMemberId`, `kind`, `shiftId`. A receipt says which receipt it cancels and which receipt cancelled it. `GET receipts/:id` also carries `issuer`: the company's name and OIB and the premises' code, name and address, as they are when it is read ("A receipt as printed").
- `POST registers/:id/shifts` - open a shift, with `openingFloat`. `GET registers/:id/shifts/current` - the open shift with its totals, or 404.
- `POST shifts/:id/close` - close, with `countedCash` and, when it differs from the expected amount, `note`.
- `GET shifts`, `GET shifts/:id` - newest first; filters `tillRegisterId`, `status`. One shift comes with its totals.
- `POST registers/:id/cash-movements` - record one, with `kind`, `amount`, `description` and `clientRequestId`. `POST cash-movements/:id/reverse` - take one back, with `reason` and `clientRequestId`. Both answer 201, or 200 with `"repeated": true`.
- `GET cash-movements` - newest first; filters `shiftId`, `tillRegisterId`, `kind`.
- `GET article-sales?from=&to=` - pieces and sales without tax per article over a range of business dates (`YYYY-MM-DD`, both required, at most 366 days).
- `GET sales?from=&to=` - sales, transactions and items per business date, and the same per business date and local hour, per currency, over a range of business dates (at most 366 days).
- `GET trading-day` - the unit's business day so far and the same weekday a week earlier, per currency: totals so far, the earlier day's whole-day sales, and the hours. No parameters; the moment is the server's.

Amounts are integer minor units. A PIN never appears on a till route. The operator's OIB is stored for the tax authority and is not returned. A receipt handled by the simulator carries the sentence it must be shown with in `fiscal.notice`.

## Deferred

- Taking back part of a receipt, cancelling from another register, an owner's approval before a cancellation, and changing a receipt's payment method without cancelling it.
- The cash maximum, booking a count's difference, closing a shift by the clock, a day's report across registers, a blind count.
- An expense category per payout, the supplier's receipt, the 700 EUR limit on cash paid to a business, cash received that is not a sale.
- Tips. The law requires them to be reported, as a message of their own tied to a fiscalized receipt.
- The pre-bill, which must carry »OVO NIJE FISKALIZIRANI RAČUN«. (Tables and tabs are the `table-service` module's: `docs/modules/table-service.md`.)
- Discounts, consumption on the house, receipts for a buyer with an OIB, packaging deposit.
- Printing. (The tablet app, `apps/till`, covers everything else in this document that a person at the counter does.)
- Numbers that run per premises instead of per register.
- The official test environment and the real tax-authority client; resending `pending` receipts on a schedule; working without a connection.
