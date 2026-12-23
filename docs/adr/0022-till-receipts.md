# ADR 0022: Receipts of the till: numbering, tax, posting, fiscalization

**Status:** Accepted
**Date:** 2026-12-07

## Context

ADR 0017 made us the system of record for native sales: the till issues receipts, numbers them and is responsible for fiscalizing them. It left the rules of a receipt to be written with the till. This ADR writes them, before the module exists, so that the groundwork in `financial`, `org` and `@bi/core` is built for a known target. The field-level model is in `docs/modules/till.md`.

Each rule was checked on 2026-12-07 against:

- **the Fiscalization Act** (Zakon o fiskalizaciji, NN 89/2025), cited below as "Act";
- **its rulebook for receipts in final consumption** (Pravilnik o fiskalizaciji računa u krajnjoj potrošnji, NN 153/2025, with the amendment NN 97/2026 that applies from 2027-01-01), cited as "Rulebook";
- **Remaris**, a widely used Croatian hospitality till, from its public manuals (Remaris Master and Remaris X), as evidence of what venues are used to.

The law leaves several of these to the taxpayer. Where it does, the rule below is our choice and says so.

## Decision

### 1. Who rang it up: a staff session, not a PIN per sale

The Act requires that a receipt shows the operator's mark and that the operator's OIB is sent with it (čl. 8, čl. 7 st. 1). It does not say how the operator identifies at the device. Remaris asks for the PIN once and the operator stays logged in until they log out.

We do the same. A staff member identifies with name and PIN and gets a **staff session**; a sale names the session. The session belongs to `org`, lasts until log-out, and has a maximum age as a safety net. A PIN is never stored on a device and never travels with a sale.

A staff member needs an OIB to ring up a sale: the OIB is a mandatory field of the receipt message (Rulebook, Privitak 1). The Act lets the taxpayer's own OIB stand in only in specific cases (čl. 8 st. 4), which a waiter is not.

The operator's mark on the receipt is the staff member's name. The taxpayer's internal act must link marks to OIBs (Act čl. 8 st. 2); our data holds that link.

### 2. Numbering: per cash register, without gaps, restarting each calendar year by default

The Act requires a three-part number (numeric number, premises mark, device number) whose numeric part follows an unbroken sequence without gaps, per premises or per device; the taxpayer chooses which and writes the rule into an internal act (čl. 9 st. 1 to 3). Each calendar year the sequence may start from any number (čl. 9 st. 4). Restarting at 1 is therefore permitted and not required.

- **Per cash register** (sequence mark `N`). It is what Remaris does, and it means two tills in a night club do not queue for one counter.
- **Restart at 1 each calendar year** by default. The year is the calendar year of the real issue time in the venue's time zone, not of the business day: a receipt issued at 00:30 on 1 January belongs to the new year's sequence.
- **A register's first number of a year can be set**, only before it has issued a receipt in that year. A venue that changes tills in June continues its sequence.
- **No gaps.** The number is taken under a lock inside the transaction that stores the receipt, as one more than the register's last. A sale that fails takes no number. This is stricter than transaction numbers in the ledger, where gaps are tolerated (ADR 0016).
- The numeric part is never 0 and has no leading zeros (Rulebook, Privitak 1; restrictive error 178).

Running the sequence per premises (mark `P`) is not built. A customer whose internal act says per premises either amends it or waits for that option.

### 3. Tax: per receipt and per combination of rates

The receipt message carries taxes as lists per rate for the whole receipt: VAT (rate, base, amount) and consumption tax (rate, base, amount). It has no lines (Rulebook, Privitak 1; Act čl. 2 st. 1 t. 7).

So the till groups a receipt's lines by their pair of rates (VAT rate, consumption tax rate) and splits each group's gross amount once, with `splitTaxInclusive` (ADR 0020). Two tax classes with the same rates are one group. The message's entry for a VAT rate is the sum over the groups with that rate.

Calculating per line would round once per line and the receipt's figures would stop matching the rates. Calculating per tax class would split what the tax authority sees as one rate.

Limits the tax authority enforces: the VAT rate must be one of the rates in force, and consumption tax lies between 0 % and 3 % (restrictive errors 182 to 184). The tax class in the financial core allows any rate; the fiscalization port refuses what the tax authority would.

### 4. Posting: the receipt is the cause, one set of accounts per business unit

- **The cause.** `transactions.source_kind` gains one value for every operational module, `module_document`, with the module's key in `source_module` and the document's id in `source_id`. The financial core learns no module names, and a document can cause at most one entry (a unique index). The receipt keeps the entry's id. This closes the backlog item "Source kind for postings made by operational modules".
- **The accounts.** One set per business unit, in the till's settings: revenue, VAT, consumption tax, card receivables. Cash is debited to the cash register's linked account, and that leg names the register. The breakdown an owner asks for (by article group, by hour) comes from receipt lines, not from more accounts.
- **The date.** The entry is dated with the business unit's business day (the hour its day starts, in its time zone). The Act has no such notion: a receipt must carry its real time of issue (čl. 7 st. 1 t. 1), and it does. The business day is ours, for the owner's reports; Remaris keeps one too and closes it by the venue's working hours.
- **Never refused by bookkeeping.** A posting is refused when a Period covering its date is closed. So that this cannot stop a sale, a Period cannot be closed until two days after its last day (`docs/domain-model.md`, Period).

### 5. One payment method per receipt

The receipt message has one payment code: G cash, K card, T transaction account, O other. A receipt paid in more than one way must be reported as "other" (Rulebook, Privitak 1), which loses the detail. Remaris X charges one method per receipt and splits a bill into several receipts when guests pay differently.

A receipt has one method, cash or card. Guests who pay differently get separate receipts.

### 6. Fiscalization: save first, fiscalize after; simulated for now

- **Order.** The receipt is stored, numbered and posted in one transaction. Fiscalization happens after that transaction commits, outside it. The Rulebook says the process of issuing a receipt must not be prevented by a fiscalization error (čl. 9 st. 3); a receipt that got no JIR is handed to the guest without one and delivered later, within two working days (Act čl. 21). A network call inside the transaction would also hold the numbering lock for as long as the tax authority takes to answer.
- **The fiscal record** lives on the receipt (`fiscal_status`, `fiscal_mode`, `zki`, `jir`). `FiscalDocument` in `docs/domain-model.md` stays as designed for invoices.
- **The simulator** is the first implementation of the port (ADR 0017). It applies the published restrictive errors and returns identifiers in the real formats. It cannot produce a real ZKI, which is a signature made with the taxpayer's certificate.
- **The mark.** A simulated receipt carries »OVO NIJE FISKALIZIRANI RAČUN« wherever it is shown or printed. The Act uses this sentence for documents that look like receipts and are not (čl. 29).
- **The next step** is the tax authority's own test environment, which needs a DEMO certificate issued for a real OIB (Act čl. 14 st. 4; Rulebook čl. 23, 24). Whether and when to apply for one is undecided.

### 7. Safe to repeat

The client sends an id of its own with each sale. A request repeated with the same id returns the receipt already issued. Without this, a tablet that retries after a dropped connection would issue a second receipt with a second number for one sale.

## Alternatives considered

- **The PIN with every sale.** Proposed first: stateless and simple. Rejected by the user in favour of what venues know. It would also have meant the tablet either asking for the PIN at every round or keeping it in memory.
- **A signed token with no server record** as the staff session. Rejected: it cannot be ended. Log-out, a changed PIN and a deactivated staff member must all end a session at once.
- **Numbers from a database sequence.** Rejected: a sequence hands out a number even when the transaction rolls back, and gaps are not allowed.
- **Fiscalize inside the transaction.** Rejected, see 6.
- **A source kind per module** (`till_receipt`, ...). Rejected: every new module would need a migration in the financial core, which would then know the modules by name.
- **Accounts per tax rate or per article group.** Deferred. Nothing in the overview needs them, and they multiply setup for every venue.
- **Date the ledger entry with the calendar day.** Rejected: a night club's Saturday would be split across two days in every report.

## Consequences

**Positive:**
- Every rule a receipt follows has a place in the law or is marked as our choice.
- A sale is one transaction: receipt, number and ledger entry exist together or not at all.
- The simulator fails where the tax authority would, so mistakes surface before a real certificate exists.

**Negative:**
- The receipt's year for numbering (real time) and its business day can differ around New Year. Both are stored.
- A receipt can exist for a while without a JIR. Something must send it again; until that is built, `pending` receipts are only visible, not retried.
- Staff sessions are a second kind of session in the system, beside the tablet's sign-in.

**Not decided here:**
- Cancelling a receipt. The Act treats it as issuing a receipt (čl. 24); Remaris issues one with negative amounts in the same sequence.
- Tips, which the Act requires to be reported (čl. 20), as a message of their own tied to a fiscalized receipt and never as a line on it.
- Shifts and cash. The Act has rules on the cash maximum and banking cash (čl. 30, 31).
- Working without a connection (ADR 0017, point 7).
- For real use the customer needs an internal act (Act čl. 9 st. 3) and must report the maker of the software in ePorezna (čl. 17). Our data holds what the internal act lists.

## Settled while building (2026-12-08)

The module was built the day after this ADR. Five points were decided in the code and are recorded here so that the ADR and the code say the same thing. None changes a decision above.

- **The numbering lock is per cash register, not per register and year.** The year a number belongs to is the year of the moment the number is taken, so the clock has to be read while the lock is held; a lock whose key contains the year would need the year first. Reading the clock under the lock also means that on one register a higher number never carries an earlier time.
- **The ledger entry is posted before the receipt row is written**, inside the same transaction. The row's `transaction_id` is NOT NULL, and the entry names the receipt as its cause, so the receipt's id is asked of the database first (`select gen_random_uuid()`). What exists after the commit is the same either way.
- **The accounts in the till's settings must be of the right type**: revenue on a `revenue` account, the two taxes on `liability` accounts, card payments on an `asset` account. The overview counts as revenue what is credited to revenue accounts and nothing else; without the rule a wrong choice would show tax as takings, or no takings at all, and no error would point at it. The cash register's own linked account is the financial core's and is not checked yet (backlog).
- **`fiscal_mode` is written when the receipt is issued**, from the fiscalization the server runs with, and again by the attempt that fiscalizes it. A receipt that is still `pending` already says whether it is a simulated one.
- **The mode comes from `BI_FISCALIZATION_MODE`.** An unknown value stops the server from starting. So does a missing value in production: running the simulator there has to be something someone wrote down.

The simulator does not check OIBs, although the model first said it would: a value typed `Oib` has passed the checksum, and checking it again would be validating the same thing twice. Its refusals carry its own codes, not the tax authority's error numbers, which were not verified one by one.

## Cancelling a receipt (2026-12-08)

Left open above; decided with the user on 2026-12-08 and checked against the Act and the Rulebook on the same day.

**What the law says.** All obligations for issuing a receipt apply accordingly when a receipt is issued to cancel another, or to show a partial or full return (Act čl. 24 st. 1), and fiscalization may be carried out for receipts with a negative sign (čl. 24 st. 2). Not following the issuing rules for a storno receipt is an offence of its own (čl. 73 st. 1 t. 13). Software that can change the items of an issued receipt is named as a means of avoiding fiscalization (čl. 14 st. 2). That is all: neither text sets a deadline, requires a reference to the original, names the device a storno must come from, or gives it a number sequence of its own. The receipt message has no field for another receipt (Rulebook, Privitak 1). Because every issuing rule applies, a cancellation takes the next number of the ordinary sequence (čl. 9).

**Decisions.**

- **A cancellation is a receipt**: the same table, the same number sequence, fiscalized the same way, with the lines of the original negated. We store which receipt it cancels and why, and show both; the law asks for neither.
- **Whole receipts only.** The Act also allows a partial return. That is deferred.
- **Anyone logged in at the till may cancel, and must give a reason.** Chosen by the user because permissions per staff member do not exist yet; the alternative was to hold the feature back. Every cancellation records who made it, and cancellations can be listed. Remaris lets an owner approve cancellations from a phone; nothing like that is built. *Amended 2026-12-15 (ADR 0026, decision 16):* a staff member must hold the staff permission `cancel-receipts`; new staff start without it.
- **Any later day.** The law has no deadline. The cancellation is booked on the business day it is made, so the figures of the day of the sale do not change afterwards.
- **On the register that issued the receipt.** Our choice, not the law's. The ledger entry of a cash sale names its register, and the reversal copies that; cancelling at another register would take cash out of one drawer and book it against another. The cost: a venue with several tills must use the same one, and a receipt from a register that has since been deactivated cannot be cancelled until that register is reactivated.
- **The ledger entry is a reversal** of the sale's entry, not a new posting. Reversal is the ledger's own way of correcting; it copies the original's accounts and does not re-check them, so a change to the till's settings or a deactivated account cannot block a cancellation or split a sale and its cancellation across two accounts.
- **Only the till reverses the till's entries.** The financial core now refuses to reverse a Transaction caused by a module's document unless that module asks. Before, the manual endpoint could reverse a receipt's entry and take a sale out of the books while its receipt stood.
- **The database checks the arithmetic across rows at commit**: that a receipt has lines, that lines and tax lines add up to its totals, that signs fit its kind, and that a cancellation's totals are the negatives of the receipt it cancels. With two code paths writing receipts, a test alone is no longer enough.

**Not decided.** A wrong payment method has a lighter correction in the Rulebook (čl. 11: a message of its own, accepted only on the day of issue). Until that is built, cancelling and ringing up again is the only way here.

## Shifts (2026-12-08)

Left open above ("Shifts and cash"); decided with the user on 2026-12-08, after reading the Act in full for what it says about cash in a till.

**What the law says.** Nothing about shifts, an opening float or a daily closing: none of those words occur in the Act. What it has about cash is this. Only cash up to the cash maximum may stay with the taxpayer at the end of a working day (čl. 31); the amount is set by a rulebook of the Minister of Finance (čl. 32), which was not read for this decision. Cash received above the maximum must be paid into the bank account the same day, or the next working day at the latest (čl. 30 st. 6); not doing so is a serious offence (čl. 72 st. 1 t. 8). Every payout of cash to a citizen must be recorded (čl. 30 st. 5). Remaris has a "new shift" function, and its first shift of a day starts by itself.

**Decisions.**

- **A shift belongs to a register, not to a person.** Chosen by the user: each till has its own cash, so the thing that is counted in and counted out is the drawer. Everyone who sells during a shift is on its receipts.
- **No sale and no cancellation without an open shift.** Chosen by the user. Every receipt belongs to a shift, so the count at closing compares like with like. A cancellation belongs to the shift that is open when it is made, not to the shift of the sale.
- **It is called a till shift in the code.** The frontend's "shift" is a line in the staff rota; that module is still to come and will want the word.
- **Closed for good.** A closed shift cannot be reopened and its count cannot be corrected; the database refuses an update of a closed row. A count entered wrongly is explained in the note of the next shift, as it would be on paper.
- **A note is required when the count differs from the expected amount.** Our choice, as the cheapest control there is.
- **Nothing is posted to the ledger.** The float and the count are records. A difference is shown and not booked: booking it needs an account for it and the accountant's word on how.
- **Not closed by the clock.** A shift stays open until someone closes it. Remaris starts the day's first shift by itself; we start none.
- **Cash taken out or put in during a shift is not recorded yet**, on the user's decision: it is to be built next, together with its ledger side, and until then it shows as a difference.

**Not decided.** The cash maximum (the amount per category of taxpayer is in the rulebook), a day's closing across registers, and a blind count, which needs permissions per staff member.

## Cash movements (2026-12-08)

Left out of "Shifts" on purpose and decided with the user the same day.

**What the law says.** Every payout of cash to a citizen must be recorded (Act čl. 30 st. 5). Cash may be paid to another taxpayer only up to 700,00 EUR per receipt (čl. 30 st. 3). Nothing else in the Act concerns cash leaving a till during the day; the cash maximum is about what stays at the end of it.

**Decisions.**

- **Three kinds**: taken to the safe, brought from the safe, paid out. Each is a record on the register's open shift and a ledger entry in the same transaction, and each counts in the cash the shift expects at closing.
- **Two accounts in the till's settings, without waiting for the accountant.** Chosen by the user: a safe account, and one account for everything paid out, for the accountant to sort. Both are settings and can be pointed elsewhere when the accountant has spoken. Both are optional, so a venue that never moves cash this way sets neither.
- **A payout is the venue's expense in the owner's overview.** Chosen by the user. The paid-out account must be an expense account. The alternative was a neutral holding account; in a management ledger that nobody re-books, a payout parked there would never reach the owner's figures. The cost: cash the owner takes for himself has to be recorded as "to the safe", or it shows as a cost. The screen that records a movement has to say so.
- **Cash to and from the safe is not income or cost**: both sides are asset accounts.
- **Wrong entries are reversed, not edited, and only while the shift is open.** A reversal is a second record with the opposite sign and a reason; in the ledger it is the reversal of the first entry. After the shift is closed its count stands against what was recorded, so nothing recorded in it changes.
- **The 700 EUR limit is not enforced.** The till does not know whether the person paid is a business. The limit is written where a payout is described.
- **Booking cash out of a register ends a drift.** Until now the ledger's balance of a register's account only grew, because sales debited it and nothing ever credited it.

**Not decided.** An expense category per payout, attaching the supplier's receipt, and cash received that is not a sale.

## Receipts for another module's document (2026-12-11)

ADR 0025 decided that a private guest's hotel invoice is a receipt of the till. The first user is `accommodation`; nothing below names it. Approved by the user on 2026-12-11.

**What the Act says.** Nothing sets a hotel's invoice apart: the same message, the same number, the same rule for cancelling (see ADR 0025, "What the law says"). An amount charged on an invoice that is not consideration for the supply, and is shown separately, is not part of the tax base (Zakon o PDV-u, čl. 33 st. 3); the tourist tax is one. **Which element of the fiscalization message carries such an amount has not been verified.** The simulator takes it as its own figure beside the tax lines; the real client must settle it against Privitak 1 before it is written.

**Decisions.**

- **A receipt can be issued for another module's document**, through `@bi/till-api`, in that module's transaction. Everything that makes a receipt a receipt is unchanged and is the till's: the operator and their OIB, the register and its open shift, the number without gaps, the ledger entry, fiscalization after the commit.
- **Its lines come from the module, not from the catalog.** A line is a description, a whole quantity, a price for one with tax in it and a tax class. The till reads the rates of the class itself, as it does for an article, and splits the tax its own way (decision 3). The module that asks is trusted for what the line is and what it costs, the way the catalog is trusted for an article. **This is the one place where an amount reaches a receipt from outside the till, and it reaches it from a module, never from a client.**
- **A pass-through amount** is a line that is neither revenue nor a base for VAT: a description, a quantity, an amount for one, and the liability account it is owed to. It is on the receipt, in its total and in what the guest pays. It is in no tax line. In the ledger it is credited to the account named, and the till checks that the account is a liability account of the unit's company. The receipt keeps a fourth part beside net, VAT and consumption tax, and the four add up to the total.
- **A receipt remembers the document it is for**: the module's key and the document's id, as the ledger does for its entries (decision 4). A document has one receipt.
- **Such a receipt is cancelled only by its module.** A cancellation rung up at the till would leave the module believing its document was invoiced. So the till refuses it, as the ledger refuses to reverse a module's entry by hand.

  *Amended 2026-12-11, approved by the user.* The module can now ask: `@bi/till-api` has a cancellation in the caller's transaction, which takes the key of the module that asks. It is the till's own cancellation in every step ("Cancelling a receipt"): same register, open shift, next number, negated lines, reversal in the ledger, fiscalization after the commit. The pass-through part is negated with the rest and debited back to its account by the reversal. The one difference is who may ask: a receipt issued for a module's document is cancelled for that module and for nobody else, and a module that names itself for a receipt that is not a module's document has a bug, so the till throws. The cancellation itself names no document: it names the receipt it cancels. ADR 0025, "Cancelling an invoice", has what accommodation does with it.
- **Reports.** Sales by article leaves out lines that are no article. The trading day counts every receipt's net as sales, a pass-through amount never (it is not in the net), and counts as items only the pieces of taxed lines.

**Not decided.** A receipt with the buyer's OIB, payment by bank transfer, and anything about advances: ADR 0025, steps 3 and 4.

## Printing a receipt (2026-12-23)

Until now a receipt was shown on a screen and never printed. A hotel hands its guest an invoice on paper, so the reception's invoice is the first receipt to be printed, from the web app. The till's own printing at a counter is not part of this: it needs a decision on the printer.

**What the law says.** Read on 2026-12-23: the Fiscalization Act (NN 89/2025) and its rulebook (NN 153/2025) whole, and članci 78 to 82 of the VAT Act in the text in force until 31 December 2026.

- **What fiscalization adds to a receipt** (Act čl. 7 st. 1): the time of issue in hours and minutes, the operator's mark, the mark of the payment method ("novčanice, kartica, transakcijski račun, ostalo"), the JIR, the ZKI and a QR code, "osim podataka propisanih propisima kojima se uređuje obveza izdavanja računa". The issuer's name, address and OIB are not in that list; they come from those other regulations.
- **The number** is shown in three parts (čl. 9 st. 1) and printed as `number/premises/device` (rulebook, Privitak 2: "1234567890/POSL1/12").
- **The JIR and the ZKI are printed** with the other data of čl. 7 when the receipt is printed from the device (čl. 15 st. 5). The JIR is a UUID in the form 8-4-4-4-12, the ZKI 32 characters of lower-case hexadecimal (rulebook čl. 7, čl. 16 st. 3). No label for either is prescribed.
- **Without a connection** the receipt is issued with everything of čl. 7 but the JIR (čl. 21 st. 1; rulebook čl. 9 st. 2), and the ZKI is what a buyer checks it by (rulebook čl. 14).
- **The QR code** holds at least the address of the tax authority's page for checking a receipt, the JIR or the ZKI, the date and time of issue and the total, separated by separators (rulebook čl. 17). It is at least 2 by 2 centimetres with 2 millimetres clear around it, of error-correction level L or better, and neither on nor containing a picture (čl. 18). The address itself, the separator and the formats of the date and the amount are not in the rulebook.
- **A document given before the receipt** that states what is to be paid must carry »OVO NIJE FISKALIZIRANI RAČUN« (čl. 29), visibly (čl. 71 st. 1 t. 2, among the gravest offences). Nothing is said about its size or place.
- **A receipt that cancels another** is a receipt in every respect (čl. 24). For a receipt in final consumption the Act does not ask that it name the receipt it cancels.
- **Copies and reprints**: neither the Act nor the rulebook says anything. The buyer must hold the receipt "na papiru ili u drugom obliku" after leaving the premises (čl. 27 st. 1). Software must not be able to change the lines of a receipt already issued (čl. 14 st. 2).
- **An invoice under the VAT Act** (čl. 79 st. 1) carries its number and date; the seller's name, address and OIB; for a buyer who is a taxable person, the same of the buyer; quantity and usual name of what was supplied; the amount by rate of VAT; the rate; the amount of VAT by rate; and the total. A simplified invoice, up to 100,00 EUR, also names the place of supply by "broj prodajnog mjesta, poslovnog prostora, prodavaonice i slično" (čl. 79 st. 12).

**Not verified.**

- **Which regulation gives the rest of the content of a receipt to a private guest.** Čl. 78 of the VAT Act frames its duty to invoice around taxable persons and legal persons, and čl. 7 of the Fiscalization Act points to "the regulations on the duty to issue receipts" without naming them. The General Tax Act and the VAT rulebook were not read. The printed page carries everything čl. 79 st. 1 lists for a seller, which is the longer list.
- **Whether the seller's "adresa" is the registered seat or may be the premises.** The VAT Act says "adresu" and nothing more.
- **The QR code's exact content**: the address of the checking page and the formats are in a technical specification that was not found.
- The VAT Act as it stands from 1 January 2027.

**Decisions.**

- **A printed receipt is the stored receipt, laid out for paper.** Printing writes nothing, numbers nothing and is not counted: the Act knows no reprint, and a receipt's lines cannot change, so the second print is the first one again. Nothing on the page says "copy".
- **What the page carries**: the issuer (the company's name and OIB, the premises' name and address); the number in three parts; the date and time of issue; the operator's mark; the payment method in the Act's words; each line with its quantity, price and amount; an amount that is no base for VAT (a guest's tourist tax) apart from the taxed lines; for each pair of rates the base, the VAT and the consumption tax; the total; the ZKI and the JIR. A cancellation also names the receipt it cancels and the reason, which the Act does not ask and a guest will.
- **The issuer is read when the receipt is read, not stored on it** (decided with the user). The receipt stores the company's id, the premises' code and the register's code as they were; the names and the address come from the financial core as they are today. **So a receipt printed again after the company was renamed, or the premises moved, would differ from the paper first handed over.** No such receipt exists while fiscalization is simulated. The issuer's details are to be stored on each receipt before the first real one is issued (backlog); that is a migration and a step of its own.
- **The address printed is the premises'.** A company has no address on record here; its premises do, and they are where the supply is made. Whether the registered seat must be printed is not verified. If it must, the seat needs a place in the financial core, which is a step of its own (backlog).
- **No QR code is printed while fiscalization is simulated.** A code leading to the tax authority's page with an identifier that authority never issued would mislead. It belongs with the real client, and so does reading the technical specification for its content.
- **A simulated receipt prints with »OVO NIJE FISKALIZIRANI RAČUN«**, large and at the top, as decision 6 already says of every place a receipt is shown. Its ZKI and JIR are printed under the words that they are simulated.
- **A bill shown before the invoice** (accommodation's bill preview) prints with the same sentence for another reason: čl. 29. That one is the law's own demand and stays when fiscalization is real.
- **The page is in Croatian with English beside it** (decided with the user): a Croatian invoice that a foreign guest can read. The payment method is said in the Act's words, "novčanice" and "kartica".
- **It is printed by the browser.** The page is laid out for A4 and sent to whatever printer the reception's computer has. No document is made or kept on the server.

**Not decided.** Printing at a till's counter (a receipt printer, and how a tablet reaches it); an invoice sent by e-mail; a receipt with the buyer's name and OIB.

## A receipt with a buyer (2026-12-23)

Every receipt so far was issued to nobody in particular: a guest, a customer. A company whose employee stays at a hotel wants the invoice in its own name, with its OIB, so that it can book the cost. Decision 7's list of what is not built names it ("receipts for a buyer with an OIB").

**What the law says.** Read on 2026-12-23 in the Fiscalization Act (NN 89/2025); the Tax Administration's opinion was found by a search and not read whole.

- **Final consumption** is the issuing of receipts "prema građanima odnosno potrošačima ... neovisno o načinu naplate, ako ovim Zakonom nije uređeno drukčije" (čl. 2 st. 1 t. 26). Who the buyer is decides, not how they pay.
- **A supply to a taxable person in Croatia is an e-invoice** (eRačun): the issuer "dužan je izdati eRačun za tuzemne transakcije koje obavlja primatelju eRačuna" (čl. 38 st. 2), since 1 January 2026 for an issuer registered for VAT (čl. 80). A recipient is a VAT-registered taxable person in Croatia, a self-employed or profit-tax payer who is not, or a body of the state or of local government (čl. 2 st. 1 t. 24).
- **The exception** (čl. 39 st. 1): a transaction "koja se plaća gotovinom ili karticom te za koju je izdan račun i proveden postupak fiskalizacije računa prema članku 15." may be exempt from the e-invoice. Then no e-invoice may be issued for it (st. 2). The Act says "može biti izuzeta" and does not say who chooses.
- **With that receipt the buyer's OIB is sent** to the fiscalization system beside the receipt's other elements (čl. 15 st. 6); not sending it is an offence (čl. 73 st. 1 t. 4, 1,320 to 26,540 EUR for a legal person). The rulebook's message has the field, and "ako se šalje OIB primatelja računa, onda način plaćanja ne može biti T (transakcijski račun)" (NN 153/2025, Privitak 1).
- **Paid by bank transfer**, a supply to a taxable person is not covered by čl. 39 and is an e-invoice.
- **Cash between two businesses**: one obligor may pay another in cash "za nabavu proizvoda i usluga do iznosa od 700,00 eura po jednom računu" (čl. 30 st. 3 t. 1).
- **What an invoice to a taxable person carries** beside the seller's data: the buyer's name, address and OIB (VAT Act čl. 79 st. 1 t. 3).
- **A buyer without a seat in Croatia** is outside the e-invoice (a "tuzemna transakcija" has both parties in Croatia, čl. 2 st. 1 t. 34). The Act says nothing else of such a buyer.
- The Tax Administration (opinion of October 2025, as reported): a business that pays by cash or card may have its invoice fiscalized as a receipt, with its OIB sent; for every other way of paying an e-invoice is issued.

**Not verified.**

- Who chooses between the receipt and the e-invoice when a company pays at the desk, and whether a hotel may always take the receipt.
- What is issued to a foreign company.
- Whether the 700 EUR limit, which the Act words as the payer's duty, also makes the seller who takes the cash liable.
- The rulebook's rule for correcting a wrong buyer's OIB on a receipt already fiscalized (čl. 11: a new receipt "kojim se taj podatak ispravlja") was not worked through. Here a wrong buyer is corrected by cancelling the receipt and issuing another.

**Decisions.**

- **A receipt may name a buyer: a name, an address and an OIB, all three or none.** They are what čl. 79 of the VAT Act asks of an invoice to a taxable person, and the OIB is what čl. 15 st. 6 has sent.
- **The buyer is stored on the receipt, as given, and never changes.** Unlike the issuer ("Printing a receipt"), a buyer is nobody's record here: no register of companies stands behind it, so the receipt is the only place it lives.
- **The OIB is a Croatian OIB**, checked when it is given. A buyer without one cannot be named yet.
- **Only a receipt for another module's document takes a buyer for now**: a hotel's invoice, through `@bi/till-api`. A sale over the counter does not, because the tablet has no screen for one (backlog). The columns are the receipt's own, so nothing has to change when it does.
- **A receipt with a buyer is paid by cash or card**, which is every receipt there is; one paid by transfer would have to be an e-invoice and is not a receipt of the till at all.
- **Cash above 700.00 EUR is refused on a receipt with a buyer** (decided with the user): the till says so and nothing is issued, so that the reception takes a card or splits the bill. The limit is the payer's duty in the Act; refusing is our choice. It is checked for a receipt in euros; a register in another currency is not checked, the limit having no other form.
- **The buyer's OIB goes to fiscalization** with the receipt, as čl. 15 st. 6 asks. The simulator takes it and checks nothing of it.
- **A cancellation carries the buyer of the receipt it cancels**, held by the database, and is sent with the same OIB. It gives money back, so the cash limit is not asked of it.
- **A buyer's OIB is treated as personal data**: a sole trader's OIB is a person's. It is on the receipt and in its answer for whoever may read receipts, and is never logged.

**Not decided.** An e-invoice (ADR 0025 says where that belongs); a buyer named at a counter; a register of buyers; foreign buyers.
