# Module: accommodation

The prose model for the `accommodation` module. Code implements this document; when they disagree, one is wrong. The decisions behind it are in ADR 0024 and, for the guest's bill, ADR 0025.

`accommodation` is a switchable module (ADR 0018): it is on or off per business unit. It depends on `org` (where, and whose), on `financial` (the tax classes and accounts of a bill) and on `till` (which issues the invoice when a bill is paid).

**Status.** The first slice, rooms and reservations, was written and built on 2026-12-10. The second, arrivals and departures and the state of a room, was written later the same day, before its code, and built. The third slice is the guest's bill, in four steps (ADR 0025); the first of them, the bill with nothing issued or paid, was written on 2026-12-10 before its code, and the second, paying at departure, on 2026-12-11. Advances, invoices to companies, guest registration and housekeeping are listed under "Deferred".

## Purpose

`accommodation` is what the reception of a hotel works in. It holds the rooms a venue lets and the reservations made for them. A reservation holds a room for a guest from one date to another, at a price per night fixed when it is made. The reception checks the guest in when they come and out when they leave, and each room says whether a guest can go into it.

It is not a booking engine. No guest books through it; reservations are entered by the venue's staff, whoever they came from. It connects to no booking site.

It is a capability, not a kind of business: a hotel, a guest house and rooms above a restaurant all let rooms.

## Entity overview

- **RoomType** - a kind of room the venue lets: what it is called, how many it sleeps, what a night costs.
- **Room** - one room, with its number.
- **RatePlan** - a named adjustment of the price: with breakfast, non-refundable.
- **Reservation** - a room held for a guest for some nights.
- **BillSettings** - what a venue's bills need to know: the tourist tax, and the tax class of each department.
- **StayCharge** - something added to a stay's bill by hand: a minibar, a laundry.
- **StayInvoice** - which receipt of the till a bill of a stay became when it was paid.
- **StayGuest** - one person of a stay, with the particulars the law asks a hotel to record and report.
- **FoundItem** - something a guest left behind: where it was found, where it is kept, and how it ended.

## Decisions that shape the model (2026-12-10)

- **A reservation holds one room from the moment it is made.** If no room of the asked type is free for every night, the reservation is refused. There is no overbooking and no reservation without a room. This is the frontend's rule.
- **A price is per room per night and includes VAT** (decided with the user). It is what a guest is quoted. Tourist tax is not in it; it comes with the guest's bill.
- **The price per night is fixed on the reservation when it is made.** Changing a room type's price or a rate plan afterwards changes no reservation.
- **Nights are calendar dates of the venue.** A stay from the 10th to the 12th is two nights, the 10th and the 11th; the room is free for someone else from the 12th.
- **A cancelled reservation frees its room and stays on record.** So does one whose guest did not come.
- **Whoever is signed in may make and change reservations**, until the server has roles. A reservation records who.
- **A reservation's guest is a name and, if given, an e-mail address and a phone number.** The people who actually stay are its StayGuests, entered at the reception (ADR 0027).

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

**The state of a room** (second slice).

- `housekeeping_status` - `clean`, `inspected` or `dirty`. A new room is `clean`. It follows the room's housekeeping task (see "HousekeepingTask"): a room is `dirty` exactly when it has a task that is not finished.
- `out_of_order_since`, `out_of_order_reason`, `out_of_order_by` - set together while the room is out of order, empty otherwise. The reason is 1 to 200 characters.

**What a screen shows** is one status, worked out when the room is read and stored nowhere:

- `out-of-order` if the room is out of order;
- otherwise `occupied` if a reservation of the room is `in-house`;
- otherwise its cleaning state.

A room is **ready** when that status is `clean` or `inspected`: a guest can go in now.

- A room is set out of order with a reason, and not while a guest is in it. Every reservation that holds it is moved to another room of the type that is free for its nights; if one cannot be moved, nothing is changed and the answer says which reservations are in the way.
- A room out of order takes no reservation and no guest. Returning it to service leaves it `dirty`.
- A room with a guest in it cannot be deactivated, like one that is held.
- Only the present is kept of out of order: earlier periods are not recorded. Earlier cleans are, as housekeeping tasks.

## HousekeepingTask

**Purpose.** One clean of one room: who is to do it, and how far it is (ADR 0024, "Housekeeping: cleaning tasks").

**Fields.**

- `id`, `tenant_id`, `business_unit_id`, `room_id`.
- `kind` - `checkout`: the full clean of an empty room. The only kind so far; a clean for a guest who is staying on comes with the hotel's rule for it.
- `status` - `pending`, `in-progress`, `done` or `inspected`.
- `reservation_id` - the stay whose guest left the room, when that is what dirtied it. Empty otherwise.
- `assignee_staff_member_id` - the staff member it is given to. Optional.
- `started_at`; `completed_at`, `completed_by`; `inspected_at`, `inspected_by` - when each step was taken and which signed-in user said so.
- `issue` - something the clean found, in words, at most 500 characters. Optional.
- `created_by`, `created_at`, `updated_at`.

**Invariants.**

- **A room has at most one task that is `pending` or `in-progress`**, and has one exactly when it is `dirty`. A task is written in the transaction that makes a room dirty: a check-out, a payment that ends a stay, a guest moved out of the room, a room returned to service, a room said to be dirty by hand. A room that already has such a task gets no second one.
- `completed_at` is set exactly when the task is `done` or `inspected`; `inspected_at` exactly when it is `inspected`.
- A task is never deleted, and of a task only its progress changes: status, assignee, the moments, the issue.
- A task and its room are of one business unit.

**What can be done with a task.**

- `assignHousekeepingTask` - give it to a staff member who works at the venue, or to nobody. Only while it is `pending` or `in-progress`.
- `startHousekeepingTask` - `pending` becomes `in-progress`. Asked again, nothing changes.
- `completeHousekeepingTask` - `pending` or `in-progress` becomes `done`, with an optional `issue`, and **the room becomes `clean`**.
- `inspectHousekeepingTask` - `done` becomes `inspected`, and the room becomes `inspected` if it is still `clean`. Asked again, nothing changes.

Setting a room's cleaning state by hand (`setRoomHousekeepingStatus`) goes the same way: `clean` finishes the room's task, `inspected` finishes and inspects it, `dirty` writes one.

**The board** (`readHousekeepingBoard`) is what housekeeping looks at for the venue's calendar date: every task still to do, whatever day it is from; the tasks finished today; a task finished earlier that still waits for its inspection, while its room is as that clean left it (clean, in service and with nobody in it); and the tasks inspected today. Each with its room, the room's status, who has it, and whether **a guest is due into the room today or was due earlier**, which is worked out and stored nowhere. Beside them, the venue's staff, each with how many rooms they still have and how many they finished today.

A guest's name is not on the board.

**Someone's own rooms** (`readMyHousekeepingTasks`, ADR 0026, decision 17): of the board's tasks, those given to one staff member that are still to do, and those of theirs finished today by the venue's date. Each as the board shows it. `startHousekeepingTask` and `completeHousekeepingTask` take an optional `assignedTo`: given, a task that is not given to that staff member is `HousekeepingTaskNotFound`. Which staff member a signed-in user is, accommodation does not know; the API says.

## FoundItem

**Purpose.** Something found at the venue that is not the venue's: what it is, where it was found, where it is kept, and how it ended (ADR 0024, "Lost and found", with what the Property Act says a finder must do).

**Fields.**

- `id`, `tenant_id`, `business_unit_id`.
- `description` - what was found, 1 to 200 characters.
- `room_id` - the room it was found in. Empty for a public area.
- `reservation_id` - **the stay that last left that room** when the item was registered. Set by the module, never by a caller; empty for a public area and for a room no stay has left.
- `storage` - where it is kept, 1 to 100 characters.
- `status` - `stored`, `returned`, `handed-over` (to the police) or `disposed`.
- `found_at`, `found_by` - when it was registered, by the module's clock, and which signed-in user registered it.
- `closed_at`, `closed_by`, `closing_note` - when and by whom it ended, and to whom it went or how, at most 300 characters.
- `client_request_id`, `created_at`, `updated_at`.

No `is_active`: an item has a status and is never deleted, like a Period (ADR 0015).

**Invariants.**

- An item is `stored` exactly while it has no `closed_at`. **It ends once**: an item that has ended never changes again, which a trigger holds for everyone.
- An item that was `returned` or `handed-over` says to whom or how. A `disposed` one may.
- A stay is named only for an item found in a room. The room and the stay are of the item's own business unit.
- Where it was found, when, by whom and the stay it names never change. The description and the storage change while it is `stored`.
- **A closing note can name a person, and a description can** ("passport of ..."): personal data. Never logged; no error repeats either.

**What can be done with an item.**

- `registerFoundItem` - the description, where it is kept, and optionally a room of the venue (one out of use too). Safe to repeat by `clientRequestId`, also for two copies that race. The venue must be active. The module looks up the stay that last left the room: the guest who last checked out of it, or one moved out of it since, whom the cleaning task written for that room names; the later of the two.
- `updateFoundItem` - the description, the storage, or both (ADR 0013), while it is `stored` (`FoundItemClosed` otherwise). Nothing given changes nothing.
- `closeFoundItem` - `returned`, `handed-over` or `disposed`, with a note that the first two require (`ClosingNoteRequired`). An item that already ended the same way is answered as it is; one that ended another way is `FoundItemClosed`.

Every change takes the item's row.

**What can be read** (`listFoundItems`): every item still kept, whatever its age, and those that ended in the last 90 days, the newest found first; or every item that names one stay, whatever its age. Each with its room's number and its stay's number and check-out. Not paged: what is kept is what nobody has collected yet, and the rest is bounded by the 90 days.

**Whoever registers an item is answered without the stay.** The list is for readers who may see guests.

## Room nights

**Purpose.** How much of what a hotel can sell was used: the owner's overview shows it as the hotel's utilization (`readRoomNights`, `countRoomNights`; docs/architecture.md, "The owner's overview"). Stored nowhere; worked out each time it is read.

- **Stayed** are, for a range of nights, the nights stays were charged for (`nightsCharged`): a stay that was checked in, up to the night of its check-out (at least one), or up to tonight for a guest still in the house. A cancellation and a no-show count nothing.
- **Available** are, for each night of the range, the venue's rooms not deactivated by then.
- **Not taken off**: nights a room was out of order, because only a room's present state is recorded (backlog), and the nights before a room was created, because a hotel's rooms are set up once, when it starts to use the system.
- Each venue's dates are its own: today and the night of a check-out are read in its time zone.

## The hotel's day

**Purpose.** What the hotel's Today screen shows (`readHotelToday`): tonight and last night in figures, the day at the front desk, the rooms and the cleaning. Stores nothing; worked out each time it is read, in the venue's own dates.

- **Tonight** is what is on the books: the rooms of guests in the house who stay tonight (departure after today) and of the arrivals still expected (`booked` or `confirmed`, arrival today or earlier, a night still left). A no-show or a walk-in changes it. **Available tonight** are the active rooms not out of order now.
- **Last night** counts the stays that were charged for yesterday's night (`nightsCharged`), out of the active rooms (when a room was out of order is not recorded).
- **Room revenue** of a night is the reservations' fixed prices for it added up, **without VAT**: the total is split once with the room's tax class from the bill settings (`splitTaxInclusive`), as a bill splits its lines. Without bill settings, or with prices in more than one currency, there is no room revenue (`null`); the counts stand. The screen divides it by rooms sold (ADR) and by rooms available (RevPAR).
- **Arrivals**: checked in today, and still expected today or earlier. **Departures**: checked out today, and in the house with the departure today or earlier. **In house**: the adults and children of the stays in the house, and their rooms.
- **Rooms by status**: every active room by the status it shows (`roomStatusOf`). **Housekeeping**: today's cleaning list by task status (still to do, in progress, finished today, inspected today) and how many still to clean have a guest due in today.

## The hotel's revenue

**Purpose.** What the hotel's Revenue screen shows (`readHotelRevenue`) for the last 7, 28 or 90 completed nights, against as many before, and for the eight weeks ahead. Stores nothing; worked out each time it is read, in the venue's own dates.

- **A night's figures are as on Today** ("The hotel's day"): the stays charged for that night at their reservations' fixed prices, out of the rooms not deactivated by then, revenue without VAT (each night's prices added up and split once with the room's tax class). **A period's figures are the sums of its nights.** The last night of a period is yesterday's.
- **Booking pace**: the week that holds today and the seven after, Monday to Sunday. A night before today counts as stayed; a night from today on counts every reservation that holds a room for it (`booked`, `confirmed`, `in-house`). Per week: room nights on the books out of every active room for seven nights, room revenue on the books, and **pickup**, the room nights of the week whose reservation was made in the last seven days (the first entry of its status history: when it was taken). A cancellation is not taken off pickup.
- **Channels**: the reservations due to arrive in the period, by the channel each records. Stays are those checked in; their room nights and revenue are every night charged to them. Lost is the share cancelled or marked a no-show.
- **Rate plans**: the room nights of the period by the plan each stay was booked on, with their revenue; inactive plans with nights are listed too.
- **Revenue is `null`** without bill settings or with prices in more than one currency; the counts stand. A channel's or a plan's revenue is its prices added up and split once.
- No GOPPAR: it needs the hotel's costs, which nothing records.

## Findings

`readAccommodationFindings(tx, deps, businessUnitId)` gives what of a hotel needs attention, for the group's exceptions (docs/architecture.md, "Exceptions"). Stores nothing; no guest's name is in it.

- **Guests not registered**: of the stays to register (`readStaysToRegister`), those checked in more than a day ago, and those with a report the register refused (a report not accepted that has an error recorded); how many, how many reports were refused, and the earliest check-in among them.
- **Stays left unpaid** (`readUnpaidStays`): how many, and when the first of them left.
- **Arrivals overdue**: reservations `booked` or `confirmed` whose arrival is before the venue's today; how many, and the earliest arrival.
- **Rooms out of order**: each, with its number, since when and why.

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
- `requests` - the reservation's note: what the guest asked for or said, in words ("arrives at 23:00", "a quiet room"). The screens call it "Note", because "requests" is their word for the tasks a guest's wish becomes (the `tasks` module). Optional, at most 500 characters. It can say something about a person's health (an allergy), so it is treated like the guest's name: never logged, never repeated by an error, and in no read that someone outside the reception makes.
- `status` - `booked`, `confirmed`, `in-house`, `checked-out`, `cancelled` or `no-show`.
- `checked_in_at`, `checked_out_at` - the moments of check-in and check-out. Set exactly when the status says so.
- `client_request_id` - the id the client gave the request that made it.
- `created_by` - the signed-in user who made it.
- `metadata` - hosts `status_history`: every status it had, when, set by whom, with a note if one was given; and `change_history`: every change of its dates and every correction of its guest, when and by whom (see "Changing the dates" and "Correcting the guest").
- `created_at`, `updated_at`.

**What can change after it is made**: the status, the room, the dates, the note, and of the guest the name, the e-mail, the phone and the number of adults and children. Until the guest arrives also the room type, the rate plan and the price per night ("Changing the room type, the plan and the price" below); from check-in on those three are fixed. The channel and the number never change.

There is no `is_active`: a reservation has a status, like a Period (ADR 0015). It is never deleted.

**Lifecycle.**

- `booked` when it is made, or `confirmed` at once when whoever takes it says the guest has confirmed already, as when the reception takes the booking itself.
- `booked` → `confirmed` when the guest has confirmed.
- `booked` or `confirmed` → `cancelled`.
- `booked` or `confirmed` → `no-show`, from the arrival date on: a guest who has not yet been due cannot have failed to come.
- `booked` or `confirmed` → `in-house` at check-in.
- `in-house` → `checked-out` at check-out.
- `cancelled`, `no-show` and `checked-out` are final. A guest who comes after all gets a new reservation, if a room is free.
- `booked`, `confirmed` and `in-house` **hold** the room. The other three do not.

Setting the status a reservation already has changes nothing.

**Invariants.**

- `departure` is after `arrival`, and a stay is at most 365 nights.
- The room held is of the type asked for, and both are of the reservation's business unit. The database enforces it with composite foreign keys.
- **No room is held twice for one night.** Among reservations that hold their room, no two of the same room have a night in common. The database enforces it with an exclusion constraint; the services take the venue's booking lock before they look for a free room and write.
- **One guest in a room.** At most one reservation of a room is `in-house`. The database enforces it with a unique index. This is what covers a guest who stays past the departure date, where the dates alone would call the room free.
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

`changeReservationRoom` moves a reservation that holds a room to another room of the same type, if that room is active, not out of order and free for every night. Under the venue's booking lock, as when a reservation is made.

A guest in the house is moved only into a room that is ready, and the room they leave becomes `dirty`.

## Changing the dates

`changeReservationDates` takes the business unit, the reservation, and a new arrival, a new departure, or both. It is how a guest in the house stays longer or leaves earlier, and how a reservation that has not arrived yet moves to other nights. Under the venue's booking lock, like everything that decides who holds a room.

1. Which reservation: `booked` or `confirmed`, both dates may change; `in-house`, **only the departure** (the guest arrived when they arrived: `ArrivalFixedAfterCheckIn`). A reservation that is `checked-out`, `cancelled` or a `no-show` does not change: `ReservationNotChangeable`.
2. When: `departure` is after `arrival`, at most 365 nights (`InvalidDates`). A new arrival is not before today (`ArrivalInThePast`); an arrival that has already passed may stay as it is. The departure is not in the past: for a guest in the house it is today at the earliest, which means they leave today; for a reservation not yet arrived it is after today, so that a night is left to stay (`DepartureInThePast`). Today is the venue's own calendar date.
3. Dates that are the ones it has: nothing happens and nothing is recorded.
4. The room.
   - **A guest in the house stays in their room.** It must be free for the added nights. If another reservation holds it for one of them, the change is refused with `StayRoomTaken`, which names the reservations in the way by their number and dates, never by a guest's name. The reception then moves one of the two with "Changing the room": usually the one that has not arrived.
   - **A reservation not yet arrived keeps its room if that is free for the new nights; otherwise it takes the free room of its type with the lowest number**, as a new reservation does. No free room of the type: `NoRoomFree`.
5. The price: **the price per night stays the reservation's own**, for every night, added ones included. There is one price on a reservation, fixed when it was made.
6. The change is written with a line in `change_history`: when, by whom, the dates and the room before and after.
7. Guest registration: a report of arrival carries the departure date (see "Reporting guests"). So when the departure of a stay in the house changes, every arrival that was accepted is pending again and is sent again after the commit, as when a guest is corrected.

**What follows by itself.** A bill has no row: its nights and their tourist tax are worked out from the dates each time it is read, so a longer stay is a longer bill at once. A line that was moved to bill B for a night that is no longer part of the stay is simply not on any bill. A guest in the house has no invoice yet (a payment ends the stay), so no invoice is ever out of step with new dates.

**A guest who has stayed past the departure date** was tolerated before and shown as "was due". Extending the stay is now the way to put that right; the tolerance stays.

Not changed here: the room type, the rate plan, the price of the added nights (the first two and the price have their own change, before the guest arrives; see below). A stay that has ended does not change.

## Correcting the guest

`updateReservation` takes any of the guest's name, e-mail, phone, the number of adults and children, and since 2026-12-22 the reservation's note (ADR 0013: only the fields given change; none given changes nothing).

- Not for a reservation that is `checked-out`, `cancelled` or a `no-show` (`ReservationNotChangeable`).
- Adults at least 1, children from 0, and together they fit the room type's capacity (`InvalidGuests`, `TooManyGuests`).
- **Not fewer people than the guests already entered on the stay** (`FewerThanGuestsEntered`, with how many stand on it): a guest is taken off the stay first.
- **The note** (`requests`) is 1 to 500 characters, trimmed, or `null` to clear it; like the name and the contact it arrives checked by the HTTP layer, and the table's own CHECK holds it. Before 2026-12-22 it could only be said when the reservation was made, so a guest who phoned the day after to say they would arrive late could not have it added. It follows the same rule as the rest: not on a stay that is over.
- The change is written with a line in `change_history`: when, by whom, and **which fields changed, not their values**. The name, the contact and the note are personal data and are kept in one place, the reservation itself.

The number of adults and children is what the tourist tax is worked out from for anyone not yet entered as a guest, so a bill follows the correction by itself.

It takes the reservation's row, not the booking lock: nothing here decides who holds a room.

## Changing the room type, the plan and the price

`changeReservationTerms` takes a reservation and any of a room type, a rate plan and a room, and says what happens to the price: `keep` or `new`. It is for a reservation **that has not arrived**: an upgrade at the desk before check-in, a booking changed by phone from a double to a family room. Before 2026-12-22 these three were fixed when the reservation was made, and such a change meant cancelling and booking again under a new number.

- **Only `booked` and `confirmed`.** A guest in the house is refused with `TermsFixedAfterCheckIn`: the nights already slept were sold at the stay's price, and a different price from tonight on needs a price per stretch of nights, which is not built. A stay that is over, cancelled or a no-show is `ReservationNotChangeable`. **The database holds the same rule for anyone**: a trigger refuses a new room type, rate plan or price on a reservation that has a check-in or is final.
- **The room type and the rate plan** are of the venue and active (`RoomTypeNotFound`, `RoomTypeInactive`, `RatePlanNotFound`, `RatePlanInactive`). Either may be left out and then stays.
- **The people fit the new type** (`TooManyGuests`, with its capacity).
- **The price is never typed.** `keep` leaves the stay's price per night as it is: an upgrade free of charge. `new` is the price a new booking of that type and plan would get today (`nightlyRate` of the type's price and the plan's adjustment). A new price in another currency than the stay's is refused (`RateCurrencyDiffers`): a bill is in one currency.
- **The room.** With a new type the reservation takes a room of it for all its nights: the one asked for (`RoomNotFound`, `RoomNotOfType`, `RoomInactive`, `RoomNotFree`), otherwise the free room of the type with the lowest number (`NoRoomFree`, and nothing changes). With the same type the room stays; a room is changed by `changeReservationRoom`.
- Nothing given that differs from what the reservation has changes and records nothing.
- The change is written with a line in `change_history`: when, by whom, and the room type, the rate plan, the room and the price per night before and after. None of that is personal data.

The bill follows by itself: no night has been charged before check-in, and every night is worked out at the reservation's one price. It takes the venue's booking lock, like everything that decides which room is free.

## Which room is free

A room is free for a stay when it is active, not out of order, and no reservation that holds it has a night in common with the stay. One more case: a room whose guest is still in it after the departure date is not free for a stay that begins today or earlier. The guest has the room until they are checked out.

## Checking a guest in

`checkInGuest` takes the reservation and optionally a room and a note.

1. The reservation is `booked` or `confirmed`. One that is `in-house` already is returned as it is.
2. Today, by the venue's calendar, is on or after `arrival` (`TooEarlyForCheckIn`) and before `departure` (`StayHasEnded`): a stay with no night left is a no-show.
3. The room is the one held, or the one named: of the reservation's type, active, not out of order (`RoomOutOfOrder`), with no guest in it (`RoomOccupied`), ready (`RoomNotReady`), and, if it is another room than the one held, free for the stay (`RoomNotFree`).
4. The reservation becomes `in-house` in that room, with the moment and the note in its history.

No identity document is recorded and nothing is reported to anyone. Guest registration is a later slice.

## Checking a guest out

`checkOutGuest` takes the reservation and optionally a note. The reservation is `in-house`; one that is `checked-out` already is returned as it is. It becomes `checked-out`, and its room `dirty`.

It can be done on any day: before the departure date the room is free again from that moment, after it the guest has overstayed.

A stay with something to pay does not end this way: paying its bill ends it ("Paying a bill"), and what this operation asks of a bill is in "Checking out with a bill".

## The guests of a stay

**Read ADR 0027 before changing any of this.** It has what the Tourist Tax Act, the eVisitor rulebook and the new Hospitality Act ask, article by article, and what is not verified.

### StayGuest

**Purpose.** One person who sleeps in the hotel on a reservation. The law asks that each be recorded and reported, and the tourist tax is owed per person.

**Fields** (`app.stay_guests`).

- `id` - UUID. `StayGuestId` in `@bi/core`. It is also the identifier of the guest's report to eVisitor.
- `tenant_id`, `business_unit_id`, `reservation_id` - whose guest. A composite foreign key keeps a guest in the venue of the reservation.
- `given_name`, `surname` - trimmed, 1 to 80 characters each.
- `sex` - `female` or `male`, the two values the report takes.
- `date_of_birth` - a calendar date.
- `country_of_birth`, `citizenship`, `country_of_residence` - three capital letters, an ISO 3166-1 alpha-3 code. The database checks the shape; the list is `COUNTRIES` in the module.
- `city_of_birth`, `city_of_residence` - text, 1 to 100 characters.
- `residence_address` - street and number. Optional, up to 200 characters.
- `document_type` - `identity-card`, `passport` or `other` (paired with `DOCUMENT_TYPES`).
- `document_number` - 1 to 40 characters. **Null once it has been erased**, with `document_erased_at` saying when; the two are null together or not at all.
- `tax_exemption` - the basis on which the guest pays no tourist tax, or null: `disability`, `disability-companion`, `work`, `school-trip`, `social-care`, `student`, `local-resident` (paired with `TAX_EXEMPTIONS`). A child's exemption and the half for ages 12 to 17 follow from the date of birth and are not stored.
- `removed_at`, `removed_by` - null while the guest stands. A guest entered by mistake is marked, never deleted.
- `created_at`, `created_by`, `updated_at`.
- The report's columns (third step): `registration_mode`; for the arrival `arrival_report_status` (`pending` or `accepted`), `arrival_report_attempts`, `arrival_report_error`, `arrival_reported_at`; the same four for the departure.

**All of it is personal data.** Never log a guest's name, date of birth, address or document. An error names a guest by id.

**Invariants.**

- A guest belongs to one reservation of the venue. Nobody is added to a reservation that is `cancelled` or a `no-show`.
- At most 20 standing guests on a reservation (the largest a room type can sleep).
- One person is on a stay once: the same document type, number and country of residence cannot be entered twice among its standing guests.
- A date of birth is not after the venue's today and not more than 130 years before it.
- A guest whose arrival report was accepted cannot be removed.
- Guests are never deleted. The application roles may insert and update; no delete.

**Operations.** Each takes the reservation's row first (`lockReservationById`), like every write to a bill.

- `addStayGuest(db, deps, { businessUnitId, reservationId, ...particulars })`.
- `updateStayGuest(db, deps, { businessUnitId, reservationId, guestId, ...fields })` - a partial update over `UpdatableStayGuestFields`: every particular. The document number of a guest whose number was erased cannot be written again.
- `removeStayGuest(db, deps, { businessUnitId, reservationId, guestId })` - marks the guest. Repeating it changes nothing.
- `listStayGuests(tx, businessUnitId, reservationId)` - the standing guests in the order they were entered, with how many people the reservation expects and how many are still missing.

**Complete.** A stay expects `adults + children` people. It is complete when that many guests stand on it. Check-in, check-out and payment do not wait for it (ADR 0027, decision 2).

### Stays to register

`readStaysToRegister(tx, deps, businessUnitId)`: the stays that are in the house, or were checked out in the last seven days, and still need something: a guest not entered, or (third step) a report that is pending. Each with its room, the lead name, how many are missing, and how many reports are pending. Oldest check-in first: it is the one closest to the 24 hours.

### Tourist tax per person

For a night, the stay's tourist tax is the sum over its people (`touristTaxOfNight`, pure, `domain/tourist-tax.ts`):

- for each standing guest: nothing when they have a `tax_exemption` or are under 12; half the night's amount when they are 12 to 17; the whole amount otherwise. **Age is counted on the stay's arrival date**;
- for the people not entered: the whole amount for each booked adult not accounted for by a standing guest of 12 or more. Booked children not entered pay nothing, as before guests existed.

`halfOf(money)` is the amount divided by two with a half cent rounded up. It lives in the module because it is this module's rounding rule.

A bill's tourist tax line carries what it is made of: how many people at which amount, and how many are exempt on which basis. The invoice turns that into one line per amount and **one line of zero per basis of exemption**, with its person-nights, because the Act asks that the basis be on the invoice (ADR 0027, decision 5). The words are Croatian (`INVOICE_WORDS`).

A bill therefore changes when a guest is entered or corrected. A bill with a standing invoice does not: its invoice says what was charged.

### Reporting guests

`GuestRegistrationPort` (`domain/guest-registration.ts`) has `reportArrival(report)` and `reportDeparture(report)`, each answering `accepted`, `rejected` with a reason, or `unavailable`. The composition root hands it over as `deps.guestRegistration`; the only implementation is `createSimulatedGuestRegistration`, and `mode` is `simulated`.

- **After the commit, never inside it.** `reportGuestsAfterCommit(db, deps, businessUnitId, reservationId)` reads what is pending, calls the port with no transaction open, and records each outcome. It never throws: a check-in or a check-out that succeeded stays succeeded.
- An arrival is pending for every standing guest of a stay that is in the house or was. A departure is pending once the stay is checked out and the arrival was accepted.
- Anything but `accepted` leaves the report pending, counts the attempt and keeps the reason in `*_report_error`.
- Correcting a guest whose arrival was accepted makes the arrival pending again: the report is sent whole.
- **When a departure is accepted the document number is erased** (ADR 0027, decision 3).
- `retryGuestReports(db, deps, { businessUnitId, reservationId })` is the same step, asked for from the screen.

The simulator refuses what the real interface is documented to refuse: a departure before the arrival, a departure in the future, a person already reported at the venue and not yet departed, a country it does not know. It does not know eVisitor's own code lists.

**Configuration.** `BI_GUEST_REGISTRATION_MODE`: `simulated` is the only value. An unknown value stops the boot; a missing one stops it in production.

---

## The guest's bill

What a stay owes. **A bill is not an invoice**: it has no number, is not fiscalized and posts nothing (ADR 0025, decisions 1 and 3). When it is paid, the till issues the invoice and accommodation records which receipt it is; see "Paying a bill".

A bill belongs to a reservation and has no row of its own. It is **worked out each time it is read**, from the reservation, the venue's settings and the charges added by hand.

### BillSettings

One row per business unit, written whole (`setBillSettings`), like the till's settings.

- `room_tax_class_id` - the tax class of a room night. Required.
- `minibar_tax_class_id`, `restaurant_tax_class_id`, `bar_tax_class_id`, `laundry_tax_class_id`, `other_tax_class_id` - the tax class of each department a charge can be added under. Optional: a department without one cannot be charged.
- `tourist_tax_summer`, `tourist_tax_winter` - the tourist tax per person per night, for nights from 1 April to 30 September and for the rest of the year: `Money`, zero or more. Zero means it is not charged.
- `currency` - of the two amounts.
- `tourist_tax_account_id` - the liability account the tourist tax is owed to. Optional; a bill with tourist tax on it cannot be invoiced without it.

Every tax class is one of the unit's own legal entity (a composite foreign key says so) and active when it is set. Which rate a service carries is a fact about the hotel, set with its accountant; nobody chooses it per charge.

A venue without settings has no bill to show (`BillNotSetUp`).

### What is on a bill

Three kinds of line, each on a calendar date of the venue:

- **A room night**, for each night charged, at the reservation's price per night. Department `room`.
- **Tourist tax**, for each of those nights, worked out per person (below, "Tourist tax per person"; ADR 0027, decision 4). Department `tourist-tax`. One line per night; no line when nobody of the stay pays anything and nobody is exempt.
- **A charge added by hand**, and a line that takes one off.

**The nights charged** (ADR 0025, decision 4):

- before check-in, none;
- for a guest in the house, every night from `arrival` to tonight while tonight is a night they are booked for; from `departure` on, the nights already slept, so that the morning of departure does not count a night more;
- after check-out, every night from `arrival` up to, not including, the venue's date of the check-out, and at least one;
- for a cancelled reservation or a no-show, none.

**Amounts include VAT.** The bill says how much of it is tax: its lines are grouped by their pair of rates (VAT, consumption tax), and each group's amount is split once with `splitTaxInclusive`, the way the till does it (ADR 0022, decision 3). The tourist tax is in no group: it carries no VAT and is not the hotel's revenue.

The rates are those of the tax classes as they stand when the bill is read. They are fixed when an invoice is issued, which is when the obligation arises.

### StayCharge

**Purpose.** A charge a person adds to a stay's bill, or the line that takes one off.

**Fields.**

- `id`, `tenant_id`, `business_unit_id`, `reservation_id`.
- `department` - `minibar`, `restaurant`, `bar`, `laundry` or `other`.
- `description` - what it was, trimmed, 2 to 80 characters. A removal carries the description of the charge it removes.
- `tax_class_id` - the department's tax class at the venue when the charge was added. Its rates are read when the bill is; a later change of the settings moves no charge that is already on a bill.
- `amount`, `currency` - VAT included. More than zero for a charge; for a removal the charge's amount negated.
- `charged_on` - the venue's calendar date when it was added.
- `removes_charge_id`, `reason` - set together on a removal: the charge it takes off, and why (1 to 200 characters).
- `client_request_id` - of the request that added a charge, so that a second tap adds no second minibar.
- `created_by`, `created_at`.

**Invariants.**

- **A charge is never changed or deleted.** The application's roles may insert and read, nothing else.
- A charge is taken off once, by a line of the same stay, department, tax class and currency with the amount negated. A removal is not itself taken off. The database checks each of these when the line is written.
- A charge is added while the guest is in the house or after check-out, onto a bill that has no standing invoice, under a department that has a tax class, in the currency of the reservation's price. A charge added to a stay that has ended marks the stay as unpaid (see "Checking out with a bill").
- A charge is taken off while the guest is in the house or after check-out, while the bill it is on has no standing invoice.

### The minibar

ADR 0025, "The minibar, from the housekeeper's phone".

**MinibarItem** - something the minibar offers: `name` (1 to 60 characters, unique per unit whatever its letter case), `price` (`Money`, VAT included, more than zero), `tax_class_id` (optional; without one the minibar's class of the bill settings applies), `sort_order` (a new item goes last), `is_active`. Services `createMinibarItem`, `updateMinibarItem` (`name`, `price`, `sortOrder`), `setMinibarItemTaxClass`, `deactivateMinibarItem`, `reactivateMinibarItem`, `listMinibarItems`. A change moves no charge already on a bill.

**MinibarCheck** - that someone looked: `room_id`, `reservation_id` (the stay it was charged to), `pieces` (how many were used; zero for nothing), `checked_at`, `checked_by`, `client_request_id`. Written once, never changed.

`recordMinibarCheck(db, deps, { businessUnitId, roomId, clientRequestId, used: [{ itemId, quantity }] })`, one transaction: the check and one StayCharge per item, or neither.

- The stay: the guest in the room if they leave today or earlier; otherwise, with nobody in the room, the one that last left it, if still in the house or checked out in the last 3 days. Else `NoStayForMinibar`.
- The bill: A for a guest in the house; after check-out the first without a standing invoice, else `BillAlreadyInvoiced`. The stay is then marked unpaid.
- An item that is not the unit's, or is switched off, is `MinibarItemNotOffered`. Without a tax class anywhere, `DepartmentNotSetUp`.
- Safe to repeat, also for two copies that race. The reservation's row is locked, like every write to a bill, so a payment and a check happen in turn.

`readMinibarRooms`: the rooms whose guest leaves today or was due earlier, each with when that stay's minibar was last checked today, and the items on offer. No guest, no price. `readLastMinibarCheck`: a stay's last check, for check-out.

### Two bills

A stay's lines are on bill A unless they are moved to bill B (`moveBillLines`), and can be moved back. A line is named by a key: `night:2026-12-10`, `tourist-tax:2026-12-10`, `charge:<id>`. Which lines are on B is stored per stay and key; a line that was never moved has no row.

A removal has no place of its own: it is on the bill of the charge it takes off.

Lines can be moved for any reservation that is not cancelled or a no-show, while neither bill has a standing invoice: nothing moves to or from a bill that has one. Each bill has its own total, its own tax figures and its own invoice.

### Paying a bill

`payStayBill` takes the reservation, which bill (A or B), `cash` or `card`, the till register, the staff session of whoever takes the payment, the client's request id, and optionally a **buyer**: a company's name, address and OIB, when the invoice is to be in its name.

1. The reservation is `in-house` or `checked-out`, and that bill has no standing invoice (`BillAlreadyInvoiced`). A bill whose invoice was cancelled can be paid again.
2. If the guest is in the house they are checked out, in this same transaction: the stay ends, the room is `dirty`, and the nights on the bill are the nights stayed.
3. The bill is worked out. That bill has something on it (`NothingToPay`), and if it has tourist tax the settings name the account it is owed to (`TouristTaxAccountNotSet`).
4. The till issues the receipt for it as another module's document (`ReceiptRefused` carries the till's own reason: no open shift, no valid staff session, a staff member without an OIB, and so on). Its total must be the bill's.
5. A StayInvoice is written.

With `expectedTotal`, step 3 also compares: a bill that comes to anything else is `BillChanged`, with its total, and nothing is written.

One transaction: the stay ends, the receipt exists and the record of it exists, or none of the three. Fiscalization follows the commit. Safe to repeat by the client's request id.

**An invoice in a company's name** (ADR 0025, "A company's invoice paid at the desk"). With a buyer the till issues the receipt in that name and sends its OIB to fiscalization; nothing else about the payment differs. The buyer is typed when the bill is paid: no register of companies exists and a reservation does not say who will pay. A company that pays the room while the guest pays the rest has the bill split, Bill A in its name. Cash above 700.00 EUR is refused by the till (`ReceiptRefused` with `BusinessCashLimitExceeded`). A wrong buyer is put right by cancelling the invoice and paying the bill again. **A company that pays later by bank transfer gets no invoice here**: that is an e-invoice, which is not built; the guest is checked out without payment and the stay is listed as unpaid.

**What goes on the receipt**, for the lines of that bill: the room nights as one line under "Smještaj"; the tourist tax as a pass-through line per amount per person, its quantity the person-nights; each charge that still stands under its department. A charge that was taken off and its removal are left out.

### StayInvoice

**Purpose.** The record that a bill of a stay was paid with a receipt of the till.

**Fields.** `id`, `tenant_id`, `business_unit_id`, `reservation_id`, `bill` (1 or 2), `receipt_id`, and copied from the receipt when it was issued, so that a bill can show them without asking the till: `receipt_number` (as printed), `issued_at`, `total`, `currency`, `payment_method`. `client_request_id`, `created_by`, `created_at`.

Set together when the invoice is cancelled, and empty until then: `cancelled_at`, `cancelled_by`, `cancellation_reason` (1 to 500 characters, the till's bound), `cancellation_receipt_id` and `cancellation_receipt_number` (the receipt that takes the invoice back), `cancellation_client_request_id`.

An invoice that is not cancelled is **standing**.

**Invariants.**

- Never deleted. Changed once at most: when it is cancelled, and only in the cancellation's columns. A cancelled invoice does not change again; the database refuses it.
- A bill of a stay has at most one standing invoice, and a receipt belongs to at most one invoice.
- The receipt names this row as the document it was issued for.
- The receipt in `cancellation_receipt_id` is the till's cancellation of this invoice's receipt; the database checks it when the row is marked.

A bill shows **paid** (what its standing invoices come to) and **balance** (what is on it less that). A bill part is settled when it has a standing invoice or nothing on it.

### Cancelling an invoice

`cancelStayInvoice` takes the reservation, the invoice, a reason, the staff session of whoever cancels, and the client's request id (ADR 0025, "Cancelling an invoice").

1. The invoice is of this reservation (`StayInvoiceNotFound`) and standing (`InvoiceAlreadyCancelled`).
2. The till cancels its receipt, asked in accommodation's name (`CancellationRefused` carries the till's own reason: no open shift on the register that issued it, no valid staff session, a staff member who does not hold `cancel-receipts`, and so on).
3. The invoice is marked cancelled, with the cancellation receipt, and the stay is marked as unpaid with the reason and the invoice's number.

One transaction, the till asked first: a refusal writes nothing. Fiscalization of the cancellation follows the commit. Safe to repeat by the client's request id.

Afterwards the bill has no standing invoice: it can be corrected and paid again, which makes a new invoice. The reservation stays `checked-out`.

### Checking out with a bill

`checkOutGuest` is refused while a bill of the stay has something on it and no invoice (`BillNotSettled`, with what is owed), unless it is given a reason for leaving without paying (1 to 200 characters). The reason is the note of that departure in the stay's history, and the stay is marked (`metadata.left_unpaid`: when, by whom, the reason). A venue without bill settings has no bill, and its guests check out as before.

A stay is marked the same way in three more cases: with no reason, when one of its two bills is paid and the other is not; with no reason, when a charge is added after it has ended; and with the reason and the number of the invoice (`cancelledInvoice`), when an invoice of it is cancelled. The mark is removed when every bill with something on it has a standing invoice.

The front desk lists **stays that have ended with something still to invoice** (`readUnpaidStays`), the one that left first at the top, so that a company's stay or a guest who left without paying is not forgotten. Whether a marked stay still owes anything is worked out when the list is read, because a charge can be taken off after the guest has left.

### Writing to a bill

Every write to a stay's bill takes the reservation's row, so two of them happen in turn. None takes the venue's booking lock: a bill decides nothing about rooms.

## The front desk

What the reception looks at through the day, for the venue's calendar date:

- **Arrivals** - reservations that are `booked` or `confirmed` and due: `arrival` is today or earlier and `departure` is after today.
- **In house** - every reservation that is `in-house`.
- **Departures** - those in the house whose `departure` is today or earlier.
- How many checked in and out today, how many rooms are ready, occupied and out of order.
- **To register** - the stays whose guests are not all entered or not all reported (`readStaysToRegister`).

## The venue's booking lock

One lock per business unit, held to the end of the transaction. Everything that decides which room is free, or whether a guest can go into one, takes it first: making a reservation, moving one to another room, checking a guest in or out, setting a room's cleaning state, setting it out of order or back, taking a room out of use, putting a room into a type, and taking a type out of use. Whoever holds it is the only one looking for a free room in that venue and the only one taking a reservation number.

A hotel's reception makes a handful of reservations a minute at most, so one lock per venue costs nothing and leaves one thing to reason about. Confirming, cancelling and marking a no-show take only the reservation's row: they free a room or change nothing about it, which can make no rule false.

## What can be read

- A unit's room types, rooms and rate plans.
- **Booking options:** the active room types and rate plans, and the channels on offer, for the form that makes a reservation.
- **Reservations** that touch a range of dates, by arrival, with their room, type and plan by name.
- **Any stay, by a search** (2026-12-22; `searchReservations`): every reservation of the unit whatever its dates or status, the newest arrival first, for a guest who phones about a stay of last October or a booking for next summer. The words searched for, 2 to 100 characters, match
  - **the guest's name**, any part of it, ignoring letter case and the Croatian letters' marks (`č ć đ š ž` are read as `c c d s z`, so "anic" finds "Anić"; other accents are not folded);
  - **the reservation's number**, as "R-00369", "r369" or "369";
  - **the room's number**, exactly.

  A stay matches when any of the three does. It is paged like the list (ADR 0014), 50 at a time. It reads guests' names, so it is the reception's (`reception.read`) and nobody else's. An index on the folded name (migration 0010) keeps it quick over years of stays.
- **Free rooms** of a type for a range of dates, and the rooms a reservation could be moved to.
- **The rooms as the reception sees them:** each room with its type, its status, the guest in it, and the next reservation that is due into it. One room the same way, with its recent and coming stays.
- **The front desk**, as above.

## What switching the module off does

Every accommodation route for that business unit answers `403 module_not_enabled`, reads included. Rooms and reservations stay.

## How accommodation relates to other modules

- **org.** The business unit (active, time zone, legal entity) through `BusinessUnitLookup` from `@bi/org-api`.
- **financial.** The rates of a tax class through `TaxClassLookup` and the tourist-tax account through `AccountLookup`, both from `@bi/financial-api`. Accommodation posts nothing itself: the till's receipt does.
- **till.** A paid bill's invoice is a receipt issued through `ReceiptIssuing` from `@bi/till-api`, as another module's document (ADR 0022). `accommodation` cannot be on while `till` is off.

## HTTP

Under `/v1/business-units/:unitId/accommodation/`, behind the module guard.

- `GET`/`POST room-types`, `PATCH room-types/:id`, `POST room-types/:id/{deactivate,reactivate}`.
- `GET`/`POST rooms`, `PATCH rooms/:id`, `POST rooms/:id/{deactivate,reactivate}`.
- `GET`/`POST rate-plans`, `PATCH rate-plans/:id`, `POST rate-plans/:id/{deactivate,reactivate}`.
- `GET booking-options`.
- `GET room-board` - the rooms as the reception sees them. `GET room-board/:roomId` - one room with its stays.
- `POST rooms/:id/housekeeping-status` with `status`; `POST rooms/:id/out-of-order` with `reason`; `POST rooms/:id/return-to-service`.
- `GET front-desk`.
- `GET housekeeping` - the board. `POST housekeeping/tasks/:id/assign` with `staffMemberId` (or `null`); `POST housekeeping/tasks/:id/start`; `POST housekeeping/tasks/:id/complete` with an optional `issue`; `POST housekeeping/tasks/:id/inspect`.
- `POST found-items` with `clientRequestId`, `description`, `storage` and optionally `roomId` (201 new, 200 repeated; the answer names no stay). `GET found-items`, or `GET found-items?reservationId=` for one stay's. `PATCH found-items/:id` with `description`, `storage` or both. `POST found-items/:id/close` with `outcome` (`returned`, `handed-over`, `disposed`) and `note`. 409 `FoundItemClosed`, 400 `ClosingNoteRequired`.
- `GET reservations?from=&to=&status=`, `GET reservations/:id`, `POST reservations`. `GET reservations?search=` finds any stay (above): it takes no dates and no status (400 `invalid_query`, `reason: search_takes_no_filters`), and fewer than two characters are refused (400 `invalid_query`).
- `POST reservations/:id/{confirm,cancel,no-show}` with an optional `note`.
- `POST reservations/:id/check-in` with an optional `roomId` and `note`; `POST reservations/:id/check-out` with an optional `note`.
- `GET reservations/:id/room-choices`, `POST reservations/:id/room` with `roomId`.
- `POST reservations/:id/dates` with `arrival`, `departure` or both. The answer is the reservation, with `movedFromRoom` (a room's number, or `null`) saying whether it now holds another room. `StayRoomTaken` goes out with `inTheWay`: each reservation's `code`, `number`, `arrival` and `departure`.
- `POST reservations/:id/terms` with `price` (`keep` or `new`) and any of `roomTypeId`, `ratePlanId`, `roomId`: the room type, the plan and the price of a reservation that has not arrived. It answers the reservation, with `movedFromRoom` when it took another room.
- `PATCH reservations/:id` with any of `guestName`, `guestEmail`, `guestPhone`, `adults`, `children`, `requests`; `null` clears the e-mail, the phone or the note.
- `GET reservations/:id/bill`, or with `?leavingNow=true` what a guest in the house pays if they leave now: the nights stayed, without tonight, which is what a payment takes; `POST reservations/:id/bill/charges` with `department`, `description`, `amount`, `clientRequestId` and optionally `bill`; `POST reservations/:id/bill/charges/:chargeId/remove` with `reason`; `POST reservations/:id/bill/split` with `lines` and `bill`.
- `POST reservations/:id/bill/pay` with `bill`, `paymentMethod`, `tillRegisterId` and `clientRequestId`, and optionally `buyer` (`{ name, address, oib }`) for an invoice in a company's name (an OIB that is not one is answered 400 `invalid_buyer_oib` with a `reason` and never the OIB itself; cash above the limit 409 `BusinessCashLimitExceeded` with both amounts, as the till answers it); the staff session travels in the header `x-staff-session`, as at the till. `GET unpaid-stays`.
- `POST reservations/:id/bill/invoices/:invoiceId/cancel` with `reason` and `clientRequestId`, and the same header.
- `POST reservations/:id/check-out` also takes `unpaidReason`.
- `GET`/`PUT bill-settings`.
- `GET minibar/rooms`; `POST minibar/checks` with `clientRequestId`, `roomId`, `used` (201 new, 200 repeated). `GET reservations/:id/minibar` - whether the venue has a minibar list, and the stay's last check. `GET`/`POST minibar/items`, `PATCH minibar/items/:id`, `POST minibar/items/:id/{deactivate,reactivate}`, `PUT minibar/items/:id/tax-class` with `taxClassId` or `null`.
- `GET guest-options` - the countries, document types and bases of exemption a guest can be entered with.
- `GET reservations/:id/guests` - the guests with how many are expected and missing. `POST reservations/:id/guests`; `PATCH reservations/:id/guests/:guestId`; `POST reservations/:id/guests/:guestId/remove`.
- `GET stays-to-register`. `POST reservations/:id/guests/report` - send what is pending again.

A price is `{ "amount": 11800, "currency": "EUR" }`, in minor units. Dates are `YYYY-MM-DD`. An amount on a bill is a whole number of minor units in the bill's `currency`.

## Deferred

- Cancelling an invoice, without which an invoiced bill cannot be corrected. Paying before the stay ends. Paying one bill by two methods.
- Advances and deposits (step 3); invoices to companies, and e-invoices (step 4).
- A real eVisitor client behind the port, with its code lists (towns, document types, kinds of service), the border crossing of a resident outside the EU, and cancelling a report.
- A guest who joins a stay later or leaves it earlier than the others: every guest's arrival and departure are the stay's.
- A fee for a cancellation, a no-show or an early departure. Charges that arrive from a restaurant's or a bar's own till.
- Reading a document with a scanner or a camera. Proof of an exemption.
- The rest of housekeeping: cleans of occupied rooms, room standards, linen. For lost property: a photo, valuables logged apart, a reminder for what has been kept long, how long records are kept.
- Changing the room type or the rate plan of a reservation. A different price for nights added to a stay. A stay split across two rooms. Offering other free rooms when a guest in the house cannot stay on in theirs.
- A record of when a room was out of order, and of who cleaned it when.
- A room move written into the reservation's history.
- A register of guests across stays.
- Prices by season, by day of the week or by length of stay; prices per person.
- Any connection to a booking site.
- Roles: who may make, change or cancel a reservation.
