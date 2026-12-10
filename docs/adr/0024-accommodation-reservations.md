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
