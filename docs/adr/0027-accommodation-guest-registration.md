# ADR 0027: Accommodation: the guests of a stay, their tourist tax, and reporting them

**Status:** Accepted
**Date:** 2026-12-14

## Context

A reservation knows one name and two numbers: how many adults and how many children. That was enough to hold a room and to work out a bill (ADRs 0024 and 0025). It is not enough for two things the law asks of a hotel, both left open by those ADRs and marked there as not checked:

- every person who sleeps in the hotel is reported to the tourist board's system, eVisitor, within a day of arriving and again within a day of leaving;
- tourist tax is owed per person, and how much depends on who the person is.

This ADR is the fourth slice of accommodation (ADR 0024, decision 3), without housekeeping, which went ahead on its own. It opens with what the law says, as ADR 0022 and ADR 0025 did.

## What the law asks

Read on 2026-12-14. Each point names where it was read. The Act was read on zakon.hr, a commercial collection, in its consolidated text (NN 52/19, 32/20, 42/20); the rulebook and the new hospitality act on narodne-novine.nn.hr; the eVisitor interface on its own public documentation.

**The Tourist Tax Act** (Zakon o turističkoj pristojbi).

- čl. 22 st. 1: whoever provides overnight stays in an accommodation establishment must report in eVisitor, within 24 hours of arrival, **every person** given a night's stay, and report the departure within 24 hours of it. Children are persons.
- čl. 22 st. 9: the provider is *not obliged* to report four kinds of guest: those staying for work, professional crew, guests placed by social care, and pupils and students (čl. 5 st. 1 t. 3, 4, 6, 7).
- čl. 4 st. 1 t. 1: the tax is owed by a person staying in a municipality or town where they have no residence. Someone who lives in the town is not a payer at all.
- čl. 4 st. 2: it is paid per night stayed.
- čl. 5 st. 1: seven kinds of person do not pay: children up to 12; persons with a disability of 70 % or more, and one companion; persons staying for work, seasonal work included (st. 2); professional crew of charter and cruise vessels; participants of school trips approved by the school; guests placed by social care; pupils and students studying where they do not live.
- čl. 6: half is paid by persons "od navršenih 12 do 18 godina", and by members of international youth organisations up to 29 in hostels of that network.
- čl. 7: an exemption or a reduction is proved by documents.
- čl. 15 st. 5: at most two periods of the year, one of them 1 April to 30 September. (Already in ADR 0025.)
- čl. 16 st. 1 and 2: the tax is charged together with the service, and **the invoice shows separately the tax charged and the basis of an exemption or of a reduction**.
- čl. 17 st. 1: the hotel pays what it collected on the 1st and the 15th of each month.
- čl. 27: not reporting an arrival or a departure, not showing the tax or the basis on the invoice, and charging a wrong amount are each an offence. The amounts in the text are still in kuna.

**The eVisitor rulebook** (Pravilnik o sustavu eVisitor, NN 43/2020).

- čl. 4 st. 2: eleven things are entered about a tourist: surname and name; place, country and date of birth; citizenship; type and number of an identity document; residence and address; date and time of arrival; expected date of departure; date and time of departure; sex; a note; the number of the report.
- čl. 6 st. 2: the data are taken from an identity card, a passport or another identity document.
- čl. 6 st. 3: the basis of an exemption or a reduction is written in the note.
- čl. 6 st. 4: the departure is reported from the expected date entered at arrival; when the guest leaves at another time, that is entered.
- čl. 7 st. 6: the tourist board keeps the data for ten years. **Nothing says how long the hotel keeps its own copy.**

**The new Hospitality Act** (Zakon o ugostiteljskoj djelatnosti, NN 142/2026, in force 1 January 2027).

- čl. 11 st. 1 t. 8: a hotel keeps a list of its guests and reports them "sukladno propisu kojim se uređuje turistička pristojba": the two acts above.
- čl. 11 st. 1 t. 6: the invoice for accommodation states the amount of tourist tax.
- čl. 90: the separate rulebook on the guest book (NN 140/15) stops applying that day. Its content and its two-year retention go with it; nothing replaces them.

**The data protection agency** (AZOP, guidance for travellers, read by a research agent and not re-read): a guest shows the document; copying it or leaving it at reception is not needed and not lawful.

**eVisitor's interface** (its public Web API page).

- A report of arrival is the action `CheckInTourist`. The caller chooses its identifier, a GUID, and uses the same one to change the report, to cancel it and to report the departure (`CheckOutTourist`, with a date and a time).
- Required: the establishment's code; arrival date and time; expected departure date and time; name and surname; sex; date of birth; citizenship, country of birth and country of residence as three-letter ISO codes; town of birth and town of residence (a code from a list for Croatia, free text otherwise); document type (a code from a list) and number; how the guest arrived (in person or through an agency); the kind of service; the payment category. Optional: the street address, a middle name, e-mail and phone.
- Refused, among others: a stay that ends before it begins; the same person already reported at the establishment and not yet departed; a resident of a country outside the EU without a border crossing and its date; a payment category the establishment may not use.
- A report can be changed only while it is active, and everything is sent again.
- The published payment categories: children up to 12; children 12 to 18; persons with a disability of 70 % and more; their companion; seasonal workers; participants of school trips; pupils; students; guests of social care; persons staying in their own place of residence; the tourist in an accommodation establishment (the ordinary case); and others that do not concern a hotel. The page is dated 2022.

**Not verified.**

- On which day a person's age is counted. The Act says "do 12 godina" and "od navršenih 12 do 18" and names no day.
- How half of an amount is rounded when it does not divide.
- How long a hotel may keep a guest's document number, and whether it must keep any of it once eVisitor has it.
- The code lists of document types, of kinds of service and of ways of arrival: they are served only to a signed-in account.
- How a hotel gets access to the test environment.
- The border crossing and its date for residents outside the EU: what a hotel is expected to enter when the guest does not know.
- Whether the Act has been amended since 2020 in a way the consolidated text does not show. The fines still in kuna suggest it has not.

## Decision

### 1. A stay has guests: one row per person

`app.stay_guests` holds what the rulebook lists for each person of a reservation: names, sex, date, town and country of birth, citizenship, country, town and address of residence, the type and number of the document, and the basis of an exemption when there is one. Arrival and departure are the stay's own: the moment of check-in and of check-out.

The reservation keeps its name and its two counts. The counts say how many people are expected; the guests say who came. **A stay is complete when as many guests are entered as were booked.**

Countries are three-letter ISO codes, checked against the list in code. Towns are text: eVisitor wants a code for a Croatian town, and that list is not ours to keep until a real client exists.

A guest is added, corrected and, if entered by mistake, removed (marked, never deleted). Nobody is added to a cancelled reservation or a no-show.

### 2. Check-in does not wait for the guests

Decided with the user. The law gives a day. A guest who arrives at midnight, or a group, is checked in with whatever is entered, and the stay is listed under "To register" at the front desk until it is complete. Check-out does not wait either, and guests can still be entered afterwards: a late report is better than none.

### 3. No copy of a document, and the number is erased after the departure is reported

No scan, no photograph, no upload: there is no field for one. The type and the number are typed in, because the report needs them and a second attempt needs them again.

Decided with the user: **once a guest's departure has been reported and accepted, the document number is erased** and the row says when. The hotel has no further use for it; eVisitor holds it. The other particulars stay with the stay. This is our reading of "no longer than needed"; the retention of the rest is still an open question (backlog).

A guest's particulars are personal data of the `guest-personal` kind: the reception's roles see them, housekeeping and finance do not (ADR 0026), and nothing logs them. An error names a guest by their id, never by name or document.

### 4. Tourist tax is worked out per person

This replaces the rule of ADR 0025, decision 5 ("the reservation's adults times the amount").

For each night charged and each guest entered:

- **nothing** for a child under 12, and for a guest with a basis of exemption: a disability of 70 % or more, the companion of such a person, staying for work, a school trip, social care, a pupil or student, a resident of the town;
- **half** for a guest of 12 to 17;
- **the full amount** otherwise.

**Age is counted on the day of arrival** (ours; the Act names no day). Someone who turns 12 or 18 during a stay pays for the whole of it as they arrived.

**Half is the amount divided by two, a half cent rounded up** (ours; not verified). `halfOf` in the module, like `nightlyRate`: `@bi/core` has no division, on purpose.

**People not yet entered are charged as before**: each booked adult not accounted for by an entered guest of 12 or more pays the full amount, and children not entered pay nothing. So a bill never comes to less because the reception has not typed the guests in yet, and it comes out right once they have.

The reduction for members of youth organisations (čl. 6) is for hostels of one network and is not offered. Proof of an exemption (čl. 7) is the reception's to look at; nothing records it.

### 5. The invoice shows the tax by amount, and each basis of exemption

A bill's tourist tax line for a night is one line, as before, so that a line moved to bill B stays moved. The invoice, which is the till's receipt (ADR 0025), gets:

- a line per amount: the full amount with the number of person-nights, and the half amount with its own, described as reduced and why;
- **a line of zero for each basis of exemption**, with its person-nights, so that the basis is on the invoice as čl. 16 st. 2 asks.

The till already accepts an amount of zero on a line that is neither revenue nor a base for VAT.

### 6. Reporting is a port, with a simulator behind it

Like fiscalization (ADR 0022, decision 6): `GuestRegistrationPort` has two actions, report an arrival and report a departure, and three outcomes: accepted, rejected with a reason, unavailable. The only implementation is a simulator that refuses what the real service is documented to refuse. **Everything it handles is marked `simulated`, and every screen that shows a report says that nothing reached eVisitor.**

- The report's identifier is the guest's own id, as the interface lets the caller choose it.
- **A report never blocks and never undoes a check-in or a check-out.** It is made after the commit, with no transaction open. Anything but "accepted" leaves the report pending, with the attempt counted and the reason kept.
- An arrival is reported when a guest is entered on a stay that is in the house, and for every guest entered when a stay is checked in. A departure is reported at check-out, for each guest whose arrival was accepted.
- A pending report is sent again from the screen. Nothing sends it on a schedule (the same gap as a pending fiscal receipt).
- Correcting a guest whose arrival was accepted sends the report again, whole, as the interface asks. Such a guest cannot be removed: cancelling a report is not built.
- **All guests are reported**, the four kinds the Act does not oblige included. "Not obliged" is not "must not", and a list with gaps is harder to defend than a full one.

What the simulator cannot be: proof that a real report would be accepted. The code lists it does not have are named above.

### 7. Three steps

1. The guests of a stay, and the list of stays to register.
2. Tourist tax per person, on the bill and on the invoice.
3. Reporting, with the simulator.

## Alternatives considered

**Asking for every guest before check-in.** Simple and always complete. It turns a late arrival into a queue at the desk, and the law does not ask for it.

**Charging nothing for people not yet entered.** The bill would follow the guests exactly. It would also be too low until someone types them in, and a guest who pays at dawn would be undercharged.

**One tourist tax line per person per night.** Clear on the screen. It multiplies the lines of a bill, and a line that was moved to bill B is found by its night; one line per night keeps that.

**Keeping the document number with the stay.** It would let a report be made again years later. Nobody needs that, and it is the one field a thief would want.

**Not reporting the guests the Act does not oblige.** It follows the letter. It needs the reception to know the rule, and it leaves people in the house who are on no list.

## Consequences

**Positive:**
- The tourist tax on a bill is what the Act says for the people who came, and the invoice shows the basis of each exemption.
- The hotel has its list of guests, which the new Hospitality Act asks for from 1 January 2027.
- When a real eVisitor client is written, it goes behind a port whose calls, outcomes and retries are already in use.

**Negative:**
- The reception types more: eleven things per person.
- A simulated report is not a report. Until the real client exists a hotel using this still registers its guests in eVisitor by hand, and the screens say so.
- Three of our own choices stand in for answers the law does not give: the day age is counted on, the rounding of half, and how long the particulars are kept.
- A bill changes when a guest is entered. That is the point, and it will surprise someone.

**Neutral:**
- eVisitor works out what the hotel owes from the reports. Our figure and its figure are worked out separately; nothing compares them.
