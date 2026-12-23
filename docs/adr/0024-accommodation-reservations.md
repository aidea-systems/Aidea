# ADR 0024: Accommodation: rooms, and reservations that hold a room

**Status:** Accepted
**Date:** 2026-12-10

## Context

The plan (ADR 0021) has two things built here behind the frontend's screens before anything is shown: the till, and the system a hotel's reception works in. The till exists. This ADR starts the second: what it is, how it is cut into slices, and the rules of the first slice, rooms and reservations. The field-level model is in `docs/modules/accommodation.md`.

The frontend's hotel application has nine screens over sample data: front desk, reservations, rooms, the guest's bill, housekeeping, room standards, linen, revenue and a home screen. Its data functions were read for what they assume. Where they decide a rule, the rule below is theirs, because its screens are used as built.

## Decision

### 1. A module of its own, named for what a venue can do

`accommodation` is a switchable module that depends on `org`. A hotel's preset switches it on. (`docs/architecture.md` had called the future module "rooms"; a venue that lets rooms also takes reservations and receives guests, and the module is named for all of it.)

### 2. A reception system, not a booking engine

Reservations are entered by the venue's staff. Nothing lets a guest book, and nothing connects to a booking site. `channel` on a reservation is a label that says where it came from.

### 3. Four slices

1. Rooms and reservations. No money moves. This ADR.
2. Arrivals and departures, and whether a room is clean, dirty or out of order.
3. The guest's bill: charges, tourist tax, deposits, payments, the invoice. Fiscalization, the ledger and a check of the law, as ADR 0022 did for the till.
4. Guest registration, simulated, and housekeeping.

Each is proposed and approved on its own.

### 4. A reservation holds a room from the moment it is made

A reservation names a room type, and a room of that type is held for it at once. If none is free for every night, the reservation is refused. The held room can be changed to another free room of the same type.

This is the frontend's rule (`createHotelReservation`). It makes "no overbooking" a property of the data: among reservations that hold their room, no two of one room share a night, and the database refuses a second one with an exclusion constraint (`btree_gist`, already installed for Periods).

The services take one lock per venue before they look for a free room and write, so two receptionists taking the last room are served one after the other and the second is told no room is free. The same lock gives reservations their running number. The constraint stands behind the lock: with the lock removed, the test in which five requests take two rooms at once fails on the constraint, and no room is held twice.

### 5. A price is per room per night and includes VAT

Decided with the user on 2026-12-10, following the frontend for "per room per night". The price is what a guest is quoted, and it matches how the till's price list works (ADR 0020). Tourist tax is not part of it and arrives with the bill.

A rate plan adjusts the room type's price by a signed number of basis points. The price of a night is `rate × (10000 + adjustment) / 10000`, rounded to the minor unit, half away from zero, in `bigint` arithmetic. `@bi/core` deliberately has no multiplication of `Money` by a fraction; this rule is the module's own function, as that decision asks.

The price per night is worked out when the reservation is made and stored on it. A later change of the room type's price or of the plan changes no reservation.

### 6. Nights are calendar dates of the venue

A stay is the nights from `arrival` up to, not including, `departure`. Both are plain dates. "Today", for the rule that a reservation cannot arrive in the past, is the date in the venue's time zone.

### 7. Status, not deletion

A reservation is `booked`, then possibly `confirmed` (it can be made `confirmed` at once, which is what the frontend's dialog does when the reception takes a booking itself); either can become `cancelled` or, from the arrival date on, `no-show`. Those two are final and free the room. A reservation is never deleted and has no `is_active`, like a Period (ADR 0015). Its history of statuses is kept on it. `in-house` and `checked-out` are added with the second slice.

The status values are the frontend's own strings, hyphens included, so that no layer has to translate them.

### 8. Who

Reception works in the web app, signed in as a user; it is not a till and has no staff PIN session. Until the server has roles, any signed-in user of the tenant may make and change reservations, and a reservation records the user who made it and who set each status.

### 9. A guest is a name and a way to reach them

A reservation carries the guest's name and, if given, an e-mail address and a phone number. These are personal data: they are not logged. No identity document is stored. Guest registration with eVisitor is a later slice, and what the law requires there **has not been checked**.

### 10. Safe to repeat

Making a reservation carries a client request id. The same request sent again returns the reservation it made and holds no second room.

## Alternatives considered

- **Reserve a type, assign the room at arrival.** Rejected. It is how large hotels work, and it needs a count of free rooms per type per night to stay true while rooms go out of order and stays are extended. The frontend holds a room at once, and with a room held the rule is one constraint.
- **Allow overbooking with a warning.** Rejected. Nobody asked for it, and it turns a property of the data into a judgment on a screen.
- **Prices per person.** Rejected for now, with the user: per room, as the frontend has it.
- **Store the guest as a Party of the financial core.** Rejected for now. A Party is someone the company trades with; a guest becomes one when there is a bill in their name, which is the third slice's question.

## Consequences

- A new module, `accommodation`, with its own migrations journal. The hotel preset gains it; a hotel created before does not by itself (ADR 0018), and the organization seed switches it on for the demo hotel.
- The frontend's Reservations and Rooms screens can move into `apps/web`, showing what this slice has: no balance, no housekeeping status, no check-in.
- Reservations made in this slice have no bill. The third slice must decide what a reservation made before it owes.

## Arrivals and departures (2026-12-10)

The second slice: checking a guest in and out, and the state of a room. Approved by the user on 2026-12-10. The rules are the frontend's (`checkInGuest`, `checkOutGuest`, `setRoomOutOfOrder` in its sample-data layer) except where marked as ours.

### A guest in the house holds the room

A reservation gains two statuses, in the frontend's strings: `in-house` from check-in, `checked-out` from check-out. `in-house` holds the room like `booked` and `confirmed` do, so the exclusion constraint is replaced to count it. `checked-out` is final and holds nothing: a guest who leaves early frees the room from that moment.

The constraint knows dates, not the present. **A guest who stays past the departure date (ours)** still has the room, so two more things stand beside it: a unique index allows one `in-house` reservation per room, and the search for a free room treats a room with a guest in it as taken for any stay that begins today or earlier. Nobody is booked or checked into that room until the guest is checked out.

### "Occupied" is not stored

The frontend shows one status per room: occupied, clean, inspected, dirty, out of order. Stored as one column, "occupied" would be a second copy of "a reservation of this room is in-house", and two copies drift.

So a room stores what only the room knows: its **cleaning state** (`clean`, `inspected`, `dirty`) and whether it is **out of order** (since when, why, set by whom). What a screen shows is worked out when it is read: out of order if it is, otherwise occupied if a guest is in it, otherwise its cleaning state. A room is **ready** when that is `clean` or `inspected`.

### Check-in

Only a reservation that is `booked` or `confirmed`; not before its arrival date; into a room that is ready. The room is the one it holds, or another room of its type that is ready and free for the stay, chosen at the desk; the hold moves with it.

**A late guest (ours).** The frontend checks a reservation in on any day from its arrival on. We stop at the last night: from the departure date on there is no night left to stay, and the reservation is a no-show. Until then a guest who has not come stays among the arrivals unless someone marks the no-show.

### Check-out

Only a guest in the house, at any time. The stay becomes `checked-out` and the room `dirty`.

**No bill is looked at.** The frontend's check-out reviews the guest's bill and refuses an open balance. The bill is the third slice; until then a check-out records that the guest left and nothing about money. The third slice puts the check back.

**No guest is registered.** Check-in records no identity document and reports nothing to eVisitor. It is not a complete check-in in law; that is the fourth slice, and what the law asks **has not been checked**.

### Out of order

A room is set out of order with a reason, and not while a guest is in it. It then takes no new reservation, and returning it to service leaves it `dirty`.

**Reservations that hold it (ours).** The frontend moves each to another room of the type where one is free and otherwise leaves it without a room. Decision 4 has no reservation without a room. So all of them are moved, or nothing happens: if one cannot be moved, the room stays in service and the answer names the reservations in the way. The reception then moves or cancels them and tries again.

Only the present is kept: when a room returns to service, that it was out of order is not recorded anywhere. Occupancy figures will need the periods; they come with the screen that shows them.

### A dirty room becomes clean by hand, for now

In the frontend a room is made clean by housekeeping's tasks, the fourth slice. Without anything in between every room would end dirty and nobody could be checked in. Decided with the user: the server has one operation that sets a room's cleaning state, which housekeeping will use later, and the room's drawer gets a button the original does not have, "Mark as clean". `inspected` exists in the model and nothing sets it yet.

### One lock, still

Check-in, check-out, a move, the cleaning state and out of order all take the venue's booking lock. Each of them changes what "a room a guest can go into" means for the others, and a reception does a few of them a minute.

## Housekeeping: cleaning tasks (2026-12-14)

The first step of the fourth slice. Approved by the user on 2026-12-14. It is the frontend's Housekeeping, its supervisor board, without what nothing records yet.

### A room that is dirty has a task

A **housekeeping task** is one clean of one room. One is written whenever a room becomes dirty, in the same transaction as what made it so: a guest checks out or pays and leaves, a guest in the house is moved out of the room, a room comes back into service, or someone says by hand that a room is dirty. A room has at most one task that is still to do, so a room that is dirty already gets no second one.

So the board is never short of a room: **a room is `dirty` exactly when it has a task that is not finished**. The migration writes a task for every room that is dirty when it runs.

**Ours:** the frontend makes its tasks in a generator. That a task is written with the event that dirtied the room, and that the two cannot drift apart, is this module's rule.

### Four states, the frontend's

`pending` (to clean), `in-progress`, `done` (to inspect) and `inspected`. Finishing a task makes the room `clean`; inspecting it makes the room `inspected`, the state the second slice kept in the model and nothing set. Both are ready for a guest: an inspection is recorded, not required.

Inspecting a task changes the room only while the room is still as that clean left it. If a guest has come and gone since, the room is dirty again with a task of its own, and the old task's inspection is a record and nothing more.

### "Mark as clean" stays, and finishes the task (chosen by default)

The room's drawer keeps the button the second slice added. The user was asked whether it should stay and did not say; it stays, as proposed, because a task can lag behind the room. Setting a room's state by hand moves its task with it: `clean` finishes the task, `inspected` finishes and inspects it, `dirty` writes one. There is one path, whoever takes it.

### Departure cleans only, for now

The frontend also has stayover cleans, for rooms whose guest is staying on. How often an occupied room is cleaned is the hotel's own rule (every day, every few days, on request). The user was asked and did not say, so this step has no stayover cleans: every task is the full clean of an empty room. The kind is stored, with one value, so that the second arrives as data.

### Who cleans, and who says so

A task can be given to a staff member of the venue (`org`'s staff, through its `-api` package). The assignment is a name on the board: a staff member is not a sign-in account, so nobody is shown "their" rooms yet.

Every change is made by whoever is signed in, and their user id is kept on the task. So the supervisor board is where a task is started, finished and inspected. The frontend's "My rooms", a room attendant's own list on a phone, waits for accounts and roles; without it the board gets two buttons the original's board does not have, "Start" and "Mark as cleaned".

*Amended 2026-12-15 (ADR 0026, decision 17):* a signed-in user linked to a staff member is that person, so "My rooms" exists: the attendant sees the tasks given to their staff member and starts and finishes them. The board and its two buttons stay, for a supervisor.

### Left out

Checklists and Room standards; what a clean used, and Linen; lost and found; maintenance faults; stayover cleans. ("My rooms" came on 2026-12-15, faults on 2026-12-18 as tasks of another module, lost and found on 2026-12-23, below.) Each has its own data to decide first.

### Locks

Finishing and inspecting change whether a guest can go into a room, so they take the venue's booking lock, like every other change of a room's state, and then the task's row. Assigning and starting take the task's row only.


## The hotel's day in figures (2026-12-16)

The hotel's Today screen shows occupancy, ADR and RevPAR for tonight against last night, as the frontend's does. Decided with the user:

- **Tonight is what is on the books** (the frontend's definition): guests in the house who stay tonight, and arrivals still expected. A no-show or a walk-in changes it.
- **ADR and RevPAR are without VAT**, like all revenue in the system: a night's prices are added up and split once with the room's tax class. A hotel without bill settings has the counts and no revenue figures.
- **They are shown to whoever reads figures** (`figures.read`: the owner, the managers, finance); the reception keeps the Front desk as its first screen.

The rules are in `docs/modules/accommodation.md`, "The hotel's day".

## The hotel's revenue over time (2026-12-16)

The hotel's Revenue screen shows occupancy, ADR and RevPAR for the last 7, 28 or 90 nights against as many before, booking pace for eight weeks, channels and rate plans, as the frontend's does. Decided with the user: **GOPPAR is left out** until costs are recorded; **revenue is without VAT**, as on Today; **pickup counts reservations made in the last seven days**, cancellations not taken off (the frontend's rule). A reservation is "made" when the first entry of its status history says, which in use is when it was created. Rules in `docs/modules/accommodation.md`, "The hotel's revenue".

## Changing a stay (2026-12-21)

Until now a reservation changed only its status and its room. A guest who stayed a night longer either overstayed, which was tolerated, or got a second reservation; a booking moved by a day was cancelled and made again under a new number. A reception does both many times a day, and a reception system that cannot is the first thing a head of reception notices. The frontend has no screen for either: its reservation is made once.

### What may change

The dates, and of the guest the name, the contact and the number of adults and children. Since 2026-12-22 also the reservation's note, by the same rule as the guest's particulars: it was the one line a receptionist most often needs to add after the booking ("arrives at 23:00"), and it could only be said when the reservation was made. Not the room type, the rate plan or the price: each of those needs a rule for the nights already stayed, and none has been asked for.

A stay that has ended, a cancelled reservation and a no-show do not change. For the dates that is held in the database too, by a trigger, for anyone: the dates of a stay that ended are what its invoice was issued for.

### The room type, the plan and the price change before the guest arrives (2026-12-22)

The paragraph above said these three never change, because each needs a rule for the nights already stayed. Before check-in there are no such nights: nothing has been charged, and the bill is worked out from the reservation's one price. So a reservation that has not arrived may take another room type and rate plan, and with them either keep its price (an upgrade free of charge) or take the price a new booking would get today. A reception does this at the desk every day, and without it an upgrade was a cancellation and a new booking under a new number.

Two things are ours, not the frontend's, which has no such screen:

- **The price is not typed.** It is kept or worked out, the same two sources every price here has. A negotiated price typed at a desk would be the first amount a person enters for a room; it needs a reason and someone allowed to give it, and has not been asked for.
- **Once the guest is in the house the three are fixed again, in the database too.** A move to a better room from tonight on, or added nights at another price, means the stay has more than one price, which changes how every bill, invoice line and revenue figure is worked out. That is a step of its own.

### A guest in the house changes only the departure

The arrival is the day they came. It is what their bill starts from and what was reported to the register of guests. The database refuses a change of arrival once a reservation has a check-in.

### The price of an added night is the stay's own (decided with the user)

A reservation has one price per night, fixed when it was made. Today's price for the added nights would need a price per night, which is a larger change to the bill, the revenue figures and the invoice. Until a hotel asks for it, a guest who extends pays what they paid.

### The room: a guest stays put, a booking moves (decided with the user)

A guest in the house is in a room, so an extension keeps that room or is refused, and the refusal names what is in the way by number and dates, as taking a room out of order does. The reception decides who moves; usually it is the reservation that has not arrived, with the existing change of room. Offering other free rooms in the same step was left out as about half a day more.

A reservation that has not arrived holds a room only on paper, so it is treated as when it was made: its own room if free for the new nights, otherwise the free room of its type with the lowest number.

### Adults and children can be corrected, within what is already known (decided with the user)

The counts are what a desk corrects most at check-in, and they set the tourist tax for anyone not yet entered. They must fit the room type, and cannot go below the guests already entered on the stay: taking a person off a stay is its own step, with its own rules about what was reported.

### The history says that the guest was corrected, not what they were called

A correction records which fields changed, by whom and when. The earlier name or phone number is not kept: it was wrong, and it is personal data.

### A changed departure is reported again

eVisitor's report of arrival carries the planned departure, and a correction is sent as the whole report again (ADR 0027). So a stay in the house whose departure changes has its accepted arrivals made pending and sent after the commit. The register is simulated; the rule is the real one.

### Two buttons that are not the frontend's (decided with the user)

"Change dates", which reads "Extend or shorten stay" for a guest in the house, and "Edit guest", both in a reservation's drawer.

## Lost and found (2026-12-23)

The frontend's Housekeeping has a "Lost and found" tab and a "Found an item" button for a room attendant. Approved by the user on 2026-12-23, with four things the frontend does not have.

### What the law says

Read on 2026-12-23 in the Property Act (Zakon o vlasništvu i drugim stvarnim pravima), consolidated text NN 81/2015, čl. 134 to 139 and 392. **Whether those articles were amended after 2015 was not checked.**

- A lost thing stays its owner's. The finder "ju je ... dužan bez odgode predati onomu tko ju je izgubio, odnosno vlasniku stvari", when that person can be told from the thing or the circumstances and is not hard to reach (čl. 134 st. 1).
- Otherwise the finder hands it without delay to the nearest lost property office ("nalazni ured"), in person or through the person on whose premises it was found, who hands it over in the finder's name. A thing of negligible value is the one exception (čl. 134 st. 2). Until such offices are set up, police stations do their work (čl. 392 st. 2).
- The office keeps the thing; one that spoils or costs more to keep than it is worth is sold at auction, by the office (čl. 135). The owner has a year from the notice to claim it, and pays the costs and the finder's reward of 10 % (čl. 136, 137); after the year it goes to the finder in possession, not in ownership (čl. 138, 139).
- **Nothing in these articles is about a hotel.** They do not make whoever runs the premises the keeper, and they give nobody but the office a way to sell or dispose of a thing.

**Not read:** the Obligations Act on a hotelkeeper's liability for what guests bring; the Hospitality Act; how long such a list, which can name a person, may be kept.

What follows for the model: the first duty is to give the thing back to whoever lost it, and a hotel is the rare finder who can usually tell who that is, because it knows who stayed in the room. A thing whose owner cannot be reached goes to the police. Throwing something away is for things of no value. A hotel that keeps things for some months by its own house rules does so by custom; this module records what was done and sets no period.

### A found item is a record, and it ends once

What was found, in a room or in a public area, when, by whom, and where it is kept. It is `stored` until it ends in one of three ways: `returned` to its owner, `handed-over` to the police, or `disposed`. **`handed-over` is ours** (decided with the user): the frontend has `stored`, `returned` and `disposed`, and the law's own path for a thing nobody claims is none of those.

Ending is final and nothing is deleted. A record that has ended does not change, for anyone; the database refuses.

### Ending says to whom, or how (decided with the user)

The frontend ends an item with one click and records nothing. Here returning and handing over take a short note: who collected it or how it was sent, which police station took it. Disposing may take one. A hotel that is later told "I never got it" has something to answer with.

The note can name a person. It is personal data, like a guest's name: never logged, repeated by no error, and read only by whoever may see guests.

### The stay that last left the room (decided with the user)

An item found in a room is linked, when it is registered, to **the stay that last left that room**: the guest who last checked out of it, or a guest in the house who was moved out of it since. (A moved guest's reservation holds the new room, so the cleaning task written for the room they left is what names them; the later of the two counts.) It is a fact about the room, not a verdict about the thing: something found under a bed may be older than the last guest, and the screens say "last stay in the room", never "owner".

It is stored with the item and not worked out later, because a room's last stay changes with every departure. An item found in a public area names no stay.

The link is what lets the reception act on čl. 134 st. 1: the item's line opens the stay, where the guest's phone and e-mail are, and a stay's own record lists what was found after it, so a guest who phones is found by name and the answer is on the screen.

Housekeeping never sees the stay. Whoever registers an item is told that it is registered and nothing more.

### What can be corrected

The description and where the item is kept, while it is kept (ours; the frontend's record cannot be changed). Things are moved from a trolley to an office to a safe. Where it was found, when and by whom are fixed.

### Who

Registering is for everyone who can report a fault: an attendant, a technician, the reception, whoever runs the hotel. Reading the list, correcting and ending an item are for the reception and whoever runs the hotel (ADR 0026, amendment of 2026-12-23). **The reception has the list** (decided with the user), which in the frontend only housekeeping's supervisors have: it is the reception that answers the phone.

### Left out

A photo; valuables logged apart, with a safe; what posting an item cost and who paid; a reminder that something has been kept long; found things at a restaurant or a cafe (this is accommodation's, because a room and a stay are); how long records are kept; the finder's reward, which a hotel's staff do not claim from a guest.
