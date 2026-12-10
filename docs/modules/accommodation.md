# Module: accommodation

The prose model for the `accommodation` module. Code implements this document; when they disagree, one is wrong. The decisions behind it are in ADR 0024.

`accommodation` is a switchable module (ADR 0018): it is on or off per business unit. It depends on `org` (where, and whose).

**Status.** Written 2026-12-10, before the code, and built the same day. This is the first slice: rooms and reservations. Arrivals and departures, the guest's bill, guest registration and housekeeping are later slices and are listed under "Deferred".

## Purpose

`accommodation` is what the reception of a hotel works in. This slice holds the rooms a venue lets and the reservations made for them. A reservation holds a room for a guest from one date to another, at a price per night fixed when it is made.

It is not a booking engine. No guest books through it; reservations are entered by the venue's staff, whoever they came from. It connects to no booking site.

It is a capability, not a kind of business: a hotel, a guest house and rooms above a restaurant all let rooms.

## Entity overview

- **RoomType** - a kind of room the venue lets: what it is called, how many it sleeps, what a night costs.
- **Room** - one room, with its number.
- **RatePlan** - a named adjustment of the price: with breakfast, non-refundable.
- **Reservation** - a room held for a guest for some nights.

## Decisions that shape the model (2026-12-10)

- **A reservation holds one room from the moment it is made.** If no room of the asked type is free for every night, the reservation is refused. There is no overbooking and no reservation without a room. This is the frontend's rule.
- **A price is per room per night and includes VAT** (decided with the user). It is what a guest is quoted. Tourist tax is not in it; it comes with the guest's bill.
- **The price per night is fixed on the reservation when it is made.** Changing a room type's price or a rate plan afterwards changes no reservation.
- **Nights are calendar dates of the venue.** A stay from the 10th to the 12th is two nights, the 10th and the 11th; the room is free for someone else from the 12th.
- **A cancelled reservation frees its room and stays on record.** So does one whose guest did not come.
- **Whoever is signed in may make and change reservations**, until the server has roles. A reservation records who.
- **A guest is a name and, if given, an e-mail address and a phone number.** No identity document is stored. Guest registration (eVisitor) is not built and what the law asks of it has not been checked.

---

## RoomType

**Purpose.** A kind of room, which is what a guest asks for and what a price belongs to.

**Fields.**

- `id`, `tenant_id`.
- `business_unit_id` - the venue. Create-only.
- `name` - stored trimmed, 1 to 80 characters.
- `capacity` - how many people it sleeps, 1 to 20.
- `rate` - the price of one night for the room, VAT included: `Money`. Zero is allowed; negative is not.
- `sort_order` - a whole number from 0; lower comes first.
- `is_active`, `deactivated_at`, `metadata`, `created_at`, `updated_at`.

**Invariants.**

- A name is used once in a business unit, ignoring letter case and counting deactivated types.
- A type with an active room cannot be deactivated.
- A change of capacity or price is not checked against reservations already made: they keep the room and the price they have.

## Room

**Purpose.** One room a guest can be put in.

**Fields.**

- `id`, `tenant_id`.
- `business_unit_id` - the venue. Create-only.
- `room_type_id` - its type. Create-only: reservations are for a type and hold a room of it, so a room that changed its type would break the reservations that hold it.
- `number` - what is on the door: "101", "12A". Stored trimmed, 1 to 10 characters.
- `floor` - a whole number, -5 to 200.
- `is_active`, `deactivated_at`, `metadata`, `created_at`, `updated_at`.

**Invariants.**

- A room's type is a type of the same business unit. The database enforces it with a composite foreign key.
- A number is used once in a business unit, ignoring letter case and counting deactivated rooms.
- A room is created with an active type only.
- A room that a reservation holds for a night that has not passed cannot be deactivated.

**Not stored yet.** Whether a room is clean, dirty or out of order. That comes with arrivals and departures.

## RatePlan

**Purpose.** A named way the price of a night differs from the room type's: "With breakfast", "Non-refundable".

**Fields.**

- `id`, `tenant_id`.
- `business_unit_id` - the venue. Create-only.
- `name` - stored trimmed, 1 to 80 characters.
- `includes` - what the guest gets for it, in words. Optional, at most 200 characters.
- `adjustment_bp` - how much the price differs from the room type's, in basis points of it, up or down: 1500 is 15 % more, -1000 is 10 % less, 0 is the room type's price. From -9000 to 30000.
- `sort_order`, `is_active`, `deactivated_at`, `metadata`, `created_at`, `updated_at`.

**Invariants.**

- A name is used once in a business unit, ignoring letter case and counting deactivated plans.

**The price of a night** under a plan is the room type's price times (10000 + `adjustment_bp`) / 10000, rounded to the minor unit, half away from zero. It is worked out once, when a reservation is made, and stored on the reservation.

## Reservation

**Purpose.** A room held for a guest for some nights.

**Fields.**

- `id`, `tenant_id`, `business_unit_id`.
- `number` - a running number per business unit, from 1. Shown as the reservation's code, `R-00042`.
- `guest_name` - stored trimmed, 1 to 120 characters.
- `guest_email`, `guest_phone` - optional.
- `adults` - at least 1. `children` - from 0.
- `room_type_id` - the type asked for.
- `room_id` - the room held. Always set, also after the reservation was cancelled: it then says which room was held.
- `arrival`, `departure` - calendar dates. The nights are from `arrival` up to, not including, `departure`.
- `rate_plan_id` - the plan it was made under.
- `rate` - the price per night, VAT included, as worked out when it was made: `Money`.
- `channel` - where it came from, as a label: "Direct", "Phone", "Booking.com". 1 to 40 characters. A label only; nothing is connected.
- `requests` - what the guest asked for, in words. Optional, at most 500 characters.
- `status` - `booked`, `confirmed`, `cancelled` or `no-show`.
- `client_request_id` - the id the client gave the request that made it.
- `created_by` - the signed-in user who made it.
- `metadata` - hosts `status_history`: every status it had, when, set by whom, with a note if one was given.
- `created_at`, `updated_at`.

There is no `is_active`: a reservation has a status, like a Period (ADR 0015). It is never deleted.

**Lifecycle.**

- `booked` when it is made, or `confirmed` at once when whoever takes it says the guest has confirmed already, as when the reception takes the booking itself.
- `booked` → `confirmed` when the guest has confirmed.
- `booked` or `confirmed` → `cancelled`.
- `booked` or `confirmed` → `no-show`, from the arrival date on: a guest who has not yet been due cannot have failed to come.
- `cancelled` and `no-show` are final. A guest who comes after all gets a new reservation, if a room is free.
- `booked` and `confirmed` **hold** the room. The other two do not.

Setting the status a reservation already has changes nothing.

**Invariants.**

- `departure` is after `arrival`, and a stay is at most 365 nights.
- The room held is of the type asked for, and both are of the reservation's business unit. The database enforces it with composite foreign keys.
- **No room is held twice for one night.** Among reservations that hold their room, no two of the same room have a night in common. The database enforces it with an exclusion constraint; the services take the venue's booking lock before they look for a free room and write.
- A number is used once in a business unit. It is taken under the venue's booking lock.
- A request is written once: a `client_request_id` is used once in a business unit.

---

## Making a reservation

`createReservation` takes the business unit, the guest, adults and children, the room type, arrival and departure, the rate plan, and optionally a room, a channel, requests, and the client's request id.

1. Repeat: a reservation made by a request with this id is returned as it is, with `repeated: true`.
2. Where: the business unit is active.
3. What: the room type is of the unit and active; the rate plan is of the unit and active.
4. When: `departure` is after `arrival`; at most 365 nights; `arrival` is not before today, by the calendar of the venue's time zone.
5. Who: at least one adult; adults and children together fit the type's capacity.
6. The venue's booking lock is taken. The room: the one asked for, if it is an active room of the type and free for every night; otherwise the free active room of the type with the lowest number. No free room: `NoRoomFree`.
7. The price per night is worked out from the type's price and the plan.
8. The reservation is written as `booked`, or as `confirmed` if that was asked for, with the next number of the unit.

## Changing a reservation's status

`confirmReservation`, `cancelReservation`, `markReservationNoShow`, each with an optional note. They follow the lifecycle above. A change that the lifecycle does not allow is refused with the status the reservation has.

## Changing the room

`changeReservationRoom` moves a reservation that holds a room to another room of the same type, if that room is active and free for every night. Under the venue's booking lock, as when a reservation is made.

## The venue's booking lock

One lock per business unit, held to the end of the transaction. Everything that decides which room is free takes it first: making a reservation, moving one to another room, taking a room out of use, putting a room into a type, and taking a type out of use. Whoever holds it is the only one looking for a free room in that venue and the only one taking a reservation number.

A hotel's reception makes a handful of reservations a minute at most, so one lock per venue costs nothing and leaves one thing to reason about. A change of a reservation's status takes only that reservation's row: cancelling frees a room, which can make no rule false.

## What can be read

- A unit's room types, rooms and rate plans.
- **Booking options:** the active room types and rate plans, and the channels on offer, for the form that makes a reservation.
- **Reservations** that touch a range of dates, by arrival, with their room, type and plan by name.
- **Free rooms** of a type for a range of dates, and the rooms a reservation could be moved to.
- **The rooms as the reception sees them:** each room with its type, the reservation that holds it tonight, and the next one that will.

## What switching the module off does

Every accommodation route for that business unit answers `403 module_not_enabled`, reads included. Rooms and reservations stay.

## How accommodation relates to other modules

- **org.** The business unit (active, time zone) through `BusinessUnitLookup` from `@bi/org-api`.
- Nothing else yet. The guest's bill will bring the ledger, tax classes and fiscalization.

## HTTP

Under `/v1/business-units/:unitId/accommodation/`, behind the module guard.

- `GET`/`POST room-types`, `PATCH room-types/:id`, `POST room-types/:id/{deactivate,reactivate}`.
- `GET`/`POST rooms`, `PATCH rooms/:id`, `POST rooms/:id/{deactivate,reactivate}`.
- `GET`/`POST rate-plans`, `PATCH rate-plans/:id`, `POST rate-plans/:id/{deactivate,reactivate}`.
- `GET booking-options`.
- `GET room-board` - the rooms as the reception sees them.
- `GET reservations?from=&to=&status=`, `GET reservations/:id`, `POST reservations`.
- `POST reservations/:id/{confirm,cancel,no-show}` with an optional `note`.
- `GET reservations/:id/room-choices`, `POST reservations/:id/room` with `roomId`.

A price is `{ "amount": 11800, "currency": "EUR" }`, in minor units. Dates are `YYYY-MM-DD`.

## Deferred

- Arrivals and departures: checking a guest in and out, a room being clean, dirty or out of order, the front desk.
- The guest's bill: nightly charges, tourist tax, extras, deposits and payments, the invoice and its fiscalization.
- Guest registration (eVisitor) and identity documents.
- Housekeeping, room standards, linen, lost property.
- Changing the dates, the type or the guest of a reservation.
- A register of guests across stays.
- Prices by season, by day of the week or by length of stay; prices per person.
- Any connection to a booking site.
- Roles: who may make, change or cancel a reservation.
