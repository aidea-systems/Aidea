# ADR 0025: Accommodation: the guest's bill, and who issues a hotel's invoice

**Status:** Accepted
**Date:** 2026-12-10

## Context

ADR 0024 cut the hotel into four slices and left the third, the guest's bill, with one instruction: check the law first, as ADR 0022 did for the till. This ADR is that check, the decision that follows from it about who issues a hotel's invoice, and the rules of the first of four steps: the bill itself, with nothing issued, paid or posted.

The frontend's guest bill (`GuestBill.tsx`, `getGuestBill` and its neighbours) lists charges by date and department, adds a charge, splits the bill in two, records payments as plain entries and previews an invoice that is never issued. Its own spec says why: that application runs no till and issues no fiscal document. Ours does (ADR 0017), so the frontend settles how the bill looks and not what a payment is.

## What the law says

Researched on 2026-12-10 from the acts and from opinions of the Tax Administration (Porezna uprava). **The articles were read by a research pass, not re-read one by one for this ADR.** Each rule below names its source so that it can be; the points under "Not verified" go to the customer's accountant before a real hotel is billed.

**Tourist tax** (turistička pristojba; Zakon o turističkoj pristojbi, NN 52/19, 32/20, 42/20).

- Owed by the guest, per person per night; collected by the hotel together with the charge for the room (čl. 9, čl. 16 st. 1).
- Shown as its own amount on the invoice, with the reason for any exemption or reduction (čl. 16 st. 2). The hospitality act asks the same of the invoice and the price list (Zakon o ugostiteljskoj djelatnosti, čl. 10).
- It is revenue of the tourist boards, not of the hotel (čl. 2), and no VAT is charged on it when it is shown separately, as a pass-through item (Zakon o PDV-u, čl. 33 st. 3).
- Children under 12 are exempt, and so are some others (čl. 5); ages 12 to 18 pay half (čl. 6).
- The county assembly sets the amount each year within bounds set by regulation, with one amount for 1 April to 30 September and one for the rest of the year (NN 71/19: for hotels 10 to 20 kuna and 7 to 14 kuna; in euro about 1.33 to 2.65 and 0.93 to 1.86).
- The hotel pays it over on the 1st and the 15th of each month (čl. 17, 19).

**VAT** (Zakon o PDV-u).

- 13 % on accommodation, with or without breakfast, half board or full board (čl. 38 st. 3 t. a), and on preparing and serving meals (t. l).
- 25 % on drinks, alcoholic or not. Wellness and similar services charged separately are 25 %; one price for a whole package is 13 %.
- The obligation arises when the service is performed, which for a stay is when it ends, and on an advance when it is received (čl. 30 st. 1 and 5).

**Fiscalization** (Zakon o fiskalizaciji, NN 89/25; Pravilnik, NN 153/25).

- Every invoice to a consumer is fiscalized whatever the method of payment, a bank transfer included (čl. 3). It is the same act and the same message as a till's receipt: number in three parts, time, operator and the operator's OIB, method of payment, ZKI, JIR, QR code (čl. 7, 9).
- A document that shows payment data and is not an invoice, a pre-bill for example, must say »OVO NIJE FISKALIZIRANI RAČUN« (čl. 29).
- An issued invoice is not changed (čl. 14 st. 2); it is cancelled by a new one with negative amounts (čl. 24).

**Advances** (predujam). A document issued for an advance is an invoice and is fiscalized. Opinions of the Tax Administration differ on the invoice at departure: one says the advance invoice is not cancelled and an invoice is issued for the remainder (8 April 2026), another allows either that or cancelling it and invoicing the whole (16 June 2026).

**Business guests.** An invoice to a business is an e-invoice (eRačun). One paid by cash or card at the point of sale may instead be a fiscalized receipt that carries the buyer's OIB (čl. 39, čl. 15 st. 6); one paid by bank transfer may not.

**Not verified.**

- The VAT rate on a minibar, on laundry and on parking, and on a meal taken outside the board the guest booked.
- How a refundable security deposit is treated.
- The new Zakon o ugostiteljskoj djelatnosti (NN 142/26), in force from 1 January 2027: its text was not read.
- What an invoice to a private person must contain beyond the VAT act (Opći porezni zakon, čl. 62).
- Which element of the fiscalization message carries the tourist tax.
- No hotel-specific opinion was found on the tourist tax being free of VAT; the statute and an opinion on travel agencies say so.

One earlier note is corrected by this check: `CLAUDE.md` said that VAT on food service was the subject of a law proposal in April 2026. None was found; that month's VAT bill concerned energy.

## Decision

### 1. A private guest's invoice is a receipt of the till

To the law a hotel's invoice to a private guest and a cafe's receipt are one thing: the same act, the same message, the same numbering, the same rule for cancelling. The till already does all of it (ADR 0022): numbers without gaps per register, fiscalization after the commit, a cancellation as a second receipt, the ledger entry in the same transaction.

So accommodation does not issue invoices. It keeps the guest's bill, and when the guest pays, the till issues the receipt, at a register of the reception's own, through `@bi/till-api`, the way table service has a tab paid (ADR 0023).

The till has to learn three things for it, in the step that does it:

- a line that is not a catalog article: a description, a quantity, a price and a tax class given by the module that asks;
- an amount that is neither revenue nor a base for VAT, posted to a liability: the tourist tax;
- an operator who is a signed-in user. The reception works in the web app, not at a tablet with a PIN, and the Act still wants the operator's OIB. A user account will be linked to a staff member, who has one.

**An invoice to a company paid by bank transfer is not a receipt** and does not go through the till. It is an e-invoice, issued unpaid, with a receivable until the transfer arrives. Its home is the Invoice, Payment and PaymentAllocation of the financial core (`docs/domain-model.md`), which are designed and not built. It waits for them.

### 2. Four steps

1. **The bill.** What the guest owes. Nothing is issued, paid or posted. This ADR.
2. **Paying at departure.** The till issues the invoice, by cash or card; the ledger entry; the tourist tax as a liability; check-out refuses an open bill.
3. **Advances.** After the customer's accountant has settled which of the two readings above the hotel follows.
4. **Business guests.**

Each is proposed and approved on its own.

### 3. Step 1 records no payment

The frontend's bill records a payment as a plain entry. Here an entry that says "paid in cash" with no fiscal receipt behind it would be a record of something the Act forbids. So the first step has charges and no payments, the bill shows what is owed and no balance, and check-out goes on not looking at it. The second step brings payment and the receipt together.

### 4. Room nights and tourist tax are worked out, not posted

The frontend posts a room night and its tourist tax to the bill each night, from an import. We have no nightly job and do not need one: the VAT on a stay arises when it ends, so nothing happens in law on the nights between.

The bill is therefore worked out from the stay each time it is read: the reservation's price per night, fixed when it was made, for each night charged; and the tourist tax for each of those nights. Only what a person adds by hand is stored. When the invoice is issued, in the second step, the lines are copied onto it and stop moving.

**The nights charged** (decided with the user: an early departure pays the nights stayed):

- before check-in, none;
- for a guest in the house, every night from the arrival date to tonight, also past the departure date: a guest who stays, pays;
- after check-out, every night from the arrival date up to, not including, the venue's date of the check-out, and at least one;
- for a cancelled reservation or a no-show, none. A fee for either is not built.

A guest who arrives a day late is charged from the arrival date: the room was kept for them.

### 5. Tourist tax: per adult per night, by season

**Replaced on 2026-12-14 by ADR 0027, decision 4**: the tax is worked out per person, from the guests entered on the stay, and a person not yet entered is charged as this decision says. What follows is the rule as it stood.

A venue's settings hold two amounts per person per night, one for 1 April to 30 September and one for the rest of the year, as the county's decision does. A night's tax is the adults of the reservation times the amount of that night's season. Zero means it is not charged.

**Children are all treated as under 12, and pay nothing.** A reservation holds a count of children and no ages. The half amount for ages 12 to 18, and the other exemptions, need the guests' particulars, which arrive with guest registration. Until then a hotel with a guest of that age collects too little, and the bill's own page says how the tax was worked out.

### 6. Charges added by hand: a department, an amount with VAT in it

The frontend's departments are kept: minibar, restaurant, bar, laundry, other. A charge is a description and an amount. The amount includes VAT, like every price in this system (ADR 0020; ADR 0024, decision 5), where the frontend's hint says "net of VAT".

Each department has a tax class in the venue's settings, and that is where a charge's rates come from: which rate applies is a fact about the hotel's services, set once with the accountant, not something a receptionist chooses per charge. A department with no tax class cannot be charged. The rates apply as they stand when the bill is read and, in the second step, when the invoice is issued, which is when the obligation arises.

One department, one tax class: a restaurant charge with food and wine in it is entered as two, under Restaurant and under Bar. Charges that arrive from the restaurant's own till are not built.

A charge is never changed or deleted. A wrong one is taken off by a second line with the amount negated and a reason, as on a tab (ADR 0023).

### 7. Two bills

A stay's bill can be split in two, A and B, by moving lines: the company pays the room, the guest pays the minibar. It is the frontend's. Each will get its own invoice.

## Alternatives considered

- **Invoices of accommodation's own.** Rejected. It would be a second copy of numbering, fiscalization, cancellation and posting, in a second place, for a document the law does not tell apart from a till's receipt.
- **Build the financial core's Invoice first and issue every hotel invoice from it.** Rejected for now. It is the right home for invoices on credit and is needed for step 4. A guest who pays at the desk needs none of what it adds.
- **Post a room night to the bill every night.** Rejected: a scheduled job, and stored lines to take back when a guest leaves early, for nothing the law asks.
- **Record payments as plain entries, as the frontend does.** Rejected: see decision 3.
- **Ask for the tax class with every charge.** Rejected: see decision 6.

## Consequences

- `accommodation` gains a dependency on `financial`, for tax classes, and a settings row per venue. A venue without settings has no bill to show.
- The frontend's guest bill moves into `apps/web` without its payments, its balance and its bill review at check-out. They return with the second step.
- Stays checked out before the second step exists will have a bill and no invoice. The second step decides what becomes of them.
- The second step changes the till, which is the most carefully tested code in the repository. That is the reason it is a step of its own.

## Paying at departure (2026-12-11)

The second step. Approved by the user on 2026-12-11, with three choices of theirs marked below. What it asks of the till is in ADR 0022, "Receipts for another module's document".

### A bill is paid when the stay ends, one bill at a time

Paying a bill does two things in one transaction: the till issues the invoice, and accommodation records which receipt it is. If the guest is still in the house, the same transaction checks them out first, so the nights on the invoice are the nights stayed and nothing can be added afterwards.

A split stay has two bills and so two payments, each its own request and its own receipt, each with its own method. The first checks the guest out; the second pays a stay that has ended. A bill is invoiced once.

**Ours, not the frontend's:** the frontend takes payments at any time as plain entries. Here a payment is a fiscal receipt for everything on the bill, so it comes when the bill is complete. A guest who wants to settle the evening before departure cannot yet: they would be checked out that evening. It is in the backlog.

### One method per invoice

Cash or card, as on every receipt (ADR 0022, decision 5). A guest who pays part in cash and part by card has the bill split in two. Bank transfer is not offered: a consumer's invoice paid by transfer is fiscalized too, but it is issued unpaid, and that is step 4's.

### What is on the invoice

- Room nights as one line: the nights on that bill, at the price per night.
- Tourist tax as a pass-through line per amount per person: its quantity is the person-nights at that amount. It goes to a liability account named in the venue's bill settings. Without that account a bill with tourist tax on it cannot be invoiced.
- Each charge that still stands, with its department as the heading. A charge that was taken off, and the line that took it off, are not on the invoice: together they are nothing.

The words the system writes itself ("Noćenje", "Turistička pristojba", the departments) are Croatian: the invoice is a document under Croatian law for a Croatian tax authority, whatever language the screen is in.

The invoice's total is the bill's. The till works the tax out again from the same lines by the same rule, and accommodation refuses to go on if the two totals differ.

### Once invoiced, a bill does not move

No charge on it is taken off and no line is moved to or from it. A mistake found afterwards is corrected by cancelling the invoice, which only accommodation may ask of the till. **That is not built in this step**, and must be before a real hotel uses this: until then an invoiced bill cannot be corrected at all.

### The nights of a guest in the house (a correction to decision 4)

Decision 4 charged a guest in the house for every night to tonight. On the morning of departure that is one night too many: the guest is still in the house and tonight is not theirs. Nothing wrong was ever stored, because a bill is worked out and check-out fixed the nights; but an invoice issued from that bill would have overcharged.

The rule is now: tonight counts while it is a night the guest is booked for. From the booked departure date on, only nights already slept count.

### Who issues it: a PIN at the desk (chosen by the user)

The Act wants the OIB of the person who issued the invoice (ADR 0022, decision 1). Decision 1 above said a user account would be linked to a staff member. That is withdrawn for now: until the server has roles, everyone at a hotel signs in with one account, and a link would put one person's OIB on every invoice.

So the reception identifies itself the till's way: name and PIN once, a staff session, and the payment names the session. It is a step the original screen does not have. It can give way to a link when personal accounts exist.

### The drawer: the till's shift, opened in the till app (chosen by the user)

A receipt needs an open till shift on its register, card ones too. The reception's register is a register like any other: its shift is opened, counted and closed in the till's own app, in a browser tab at the desk, which also has cash to the safe. No shift screens are added to the hotel's.

### Leaving without paying (chosen by the user)

The frontend refuses check-out with anything owed. But a stay a company pays later by transfer cannot be invoiced until step 4, and a refusal would leave its room occupied for good. So check-out without payment is allowed with a reason, which goes into the stay's history, and the front desk lists stays that have ended with something still to invoice.

Check-out with nothing said is refused while a bill has something on it.

### The hotel has a till

`accommodation` now depends on `till`, and through it on `catalog`: a hotel's preset switches all three on. A hotel that does not take payment at the desk still needs them on, which is a cost of decision 1.

## Cancelling an invoice (2026-12-11)

Approved by the user on 2026-12-11, the same day as paying. It closes what "Once invoiced, a bill does not move" left open: until now a wrong invoice could not be put right at all.

**What the law says.** Nothing new. A hotel's invoice is cancelled like any receipt: a second receipt that takes the first one back, issued like any other, which may carry negative amounts; the receipt that was issued is never edited (ADR 0022, "Cancelling a receipt", with the articles). No deadline is set.

### The invoice is cancelled by the till, asked by accommodation

The till issues the cancellation, by its own rules (ADR 0022, "Cancelling a receipt"): the next number of the register that issued the invoice, in the shift open there now, the invoice's lines negated, the tourist tax among them, the same payment method, the name and OIB of whoever cancels, a required reason, and the reversal of the sale's ledger entry dated with the day of the cancellation. Accommodation asks for it through `@bi/till-api`, naming itself; the till still refuses everyone else (ADR 0022, "Receipts for another module's document", as amended).

One transaction: the cancellation receipt exists and the invoice is marked cancelled, or neither. The till is asked before anything of ours is written. Fiscalization follows the commit.

### What becomes of the stay

- **The bill opens again.** A bill is closed by a *standing* invoice, one that has not been cancelled. After a cancellation the bill has none: a charge can be taken off, lines can be moved between two bills that are both open, and the bill can be paid again, which is a new invoice with a new number. An invoice is cancelled once; the invoice that replaces it can be cancelled in its turn.
- **The stay stays checked out.** A cancelled invoice does not bring a guest back: the room has been cleaned and may be let. The nights on the bill are the nights stayed, as they were.
- **The stay is listed as unpaid**, with the reason and the number of the cancelled invoice, until the bill is paid again or nothing is left on it.
- **The money goes back by hand.** A cash invoice cancelled takes its amount out of what the open shift's drawer should hold, as a cancelled cash sale does; a card is refunded on the terminal. Nothing here moves money.

**Ours:** all of it. The frontend has no cancellation; its payments are plain entries.

### The invoice's own row is marked

A StayInvoice is not a fiscal document; the receipt is. So, unlike a receipt or a charge, the row itself records that it was cancelled: when, by whom, why, and which receipt cancels it. Those columns are written once, and the database refuses any change to a row that is cancelled, the way it does for a closed till shift. This keeps "a bill has at most one standing invoice" a plain unique index.

*Considered:* a second row that cancels the first, as for a charge taken off. It keeps the table insert-only, but "at most one standing invoice per bill" then needs a trigger across rows instead of an index, for a record that is not the legal one.

### Who may cancel

Whoever is at the desk with a PIN and an OIB, as at the till and as for a payment. There are no permissions yet; who cancelled and why is on the cancellation receipt and on the invoice's row. An owner's approval is in the backlog for the till and applies here the same.

*Amended 2026-12-15 (ADR 0026, decisions 15 and 16):* the person at the desk must hold the staff permission `cancel-receipts`, because the till asks it of every cancellation, this one included. And a signed-in user linked to a staff member is at the desk as that person without a PIN; their OIB is still required.

### A charge can be added after check-out (chosen by the user)

Decision 6 let a charge be added only while the guest is in the house, which is the frontend's rule. With that, a cancelled invoice could only be corrected downwards, and a minibar found by housekeeping after departure could never be invoiced.

So a charge can now be added to a stay that has ended, on a bill that has no standing invoice. For a stay whose bill A is paid that is bill B: a late charge needs no cancellation, only a second invoice. Such a stay is listed as unpaid from the moment the charge is added.

### Not in this step

Cancelling part of an invoice; a refund recorded as money; an approval before a cancellation; cancelling from another register than the one that issued it (the till's rule).

## A company's invoice paid at the desk (2026-12-23)

The fourth step, business guests, turned out to be two things that have little in common, and only the first is built.

**What the law says** is in ADR 0022, "A receipt with a buyer", read that day in the Act itself; the line under "Business guests" above was a research pass and holds. In short: a stay invoiced to a company in Croatia is an e-invoice, unless it is paid by cash or card and a receipt is fiscalized with the company's OIB; paid by transfer, it is an e-invoice and nothing else.

### Paid at the desk: the till's receipt, in the company's name

- **Paying a bill can name a buyer**: the company's name, address and OIB. The till issues the receipt with it (ADR 0022). Everything else about paying is unchanged: the bill is paid whole, by cash or card, by whoever is at the desk with an OIB of their own, and the guest in the house is checked out.
- **The buyer is typed at the desk each time** (decided with the user). There is no register of companies; a stay does not know who will pay for it until it is paid.
- **"Split bill" is how a company pays the room and the guest the rest**: Bill A in the company's name, Bill B in nobody's. That was the frontend's reason for two bills.
- **The tourist tax is on a company's invoice as on a guest's**: its own lines, no base for VAT. Not verified for an invoice to a company (the accountant is asked).
- **Cash above 700.00 EUR from a company is refused by the till**; the reception is told to take a card or split the bill.
- **A wrong buyer is corrected by cancelling the invoice** and paying the bill again, which is how every other mistake on an invoice is corrected.
- The guest's name stays on the printed page as the person who stayed. The invoice is the company's.

### Paid later by transfer: not built

An e-invoice is not a receipt and is not the till's. It needs a structured file in the European standard, an access point or an intermediary the hotel has a contract with, a classification code on every line, a fiscalization of its own, a monthly report of which invoices were paid, and somewhere for an unpaid invoice to stand until the transfer arrives: the Invoice and Payment of the financial core, which are designed and parked (ADR 0017). It is a project of its own with a choice in it that is the customer's.

**Until then** such a stay is handled as since paying was built: the guest is checked out without payment with a reason, the stay is listed as unpaid, and the hotel issues the e-invoice where it issues them today. **The system does not replace that part of a hotel's invoicing yet**, and it is probably the larger part of its company stays. This is to be said plainly to whoever is shown the reception.

### Asked of the accountant

Whether the hotel takes the receipt for every company that pays at the desk or prefers an e-invoice; how the tourist tax stands on a company's invoice; what is issued to a foreign company; which intermediary the hotel sends e-invoices through; and, still open from printing, whether an invoice must carry the hotel company's registered seat.

## The minibar, from the housekeeper's phone (2026-12-23)

Decided with the user. The frontend has only a line of a checklist for it ("Check the minibar. Record anything used on the guest bill."). Until now a room attendant told the reception, who typed it.

### When it is checked

A room reaches a housekeeper's list only at check-out, when the bill is usually paid. So **the rooms whose guest leaves today are offered to her before that**, by number, until someone has checked them. What is found after the departure can still be recorded, from the room she is cleaning.

### The phone says what was used, never whose it is or what it costs

It sends a room, items and quantities. The server finds the stay and works out the amounts from the hotel's list. The answer names no guest, bill or amount.

**Only a stay that is leaving or has just left is charged**: the guest in the room, when their departure is today or earlier; otherwise, while nobody is in the room, the stay that last left it, if it is still in the house (moved to another room) or checked out in the last three days (ours). A guest who stays on is refused. This is also what protects the room's next guest from a screen that was left open since the morning.

### Where a charge goes

Each item is an ordinary StayCharge under `minibar`, by the rules there are: taken off with a reason, never changed. A guest in the house has it on bill A. After check-out it goes on the first of the two bills without a standing invoice, and the stay is listed as unpaid. With both invoiced it is refused. **Nothing collects from a guest who has left**: the reception contacts them or takes the charge off.

### The hotel's own list

Items with a price, VAT included, kept in accommodation. Not the catalog: a hotel's is empty, has no editing screen, and accommodation does not depend on it. A charge copies the name and the price, so a change of the list moves nothing on a bill.

**An item is taxed with the minibar's tax class of the bill settings, unless it has one of its own**, because drinks and snacks can carry different rates. Choosing one asks `ledger.manage`, which only an owner holds; a manager changes names and prices. Which rate applies is the accountant's to say.

### Check-out says whether it was checked

A **check** is recorded each time, also when nothing was used. Check-out shows the last one, or that there is none. It never blocks.

### A payment says what it expects to take

A charge can now arrive from a phone while the guest is at the desk. The receptionist would tell them one total, take it on the card terminal, and the receipt would say another. So a payment may carry `expectedTotal`, and is refused with `BillChanged` when the bill has come to something else. Nothing is written. The amount is compared and never used: the server still works out what is paid.

### Left out

Stock and refilling; checks of guests who are staying on, which wait for the hotel's rule for occupied rooms; charging a card after the guest has gone.
