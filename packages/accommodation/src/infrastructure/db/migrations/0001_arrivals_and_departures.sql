-- Arrivals and departures: checking a guest in and out, and the state
-- of a room. See docs/modules/accommodation.md and ADR 0024,
-- "Arrivals and departures".
--
-- Nothing here is destructive. Rooms that exist become `clean` and in
-- service; reservations that exist keep their status, and the two new
-- columns stay empty for them, which is what their statuses require.

-- ============================================================================
-- app.rooms: the state of a room
-- ============================================================================

-- What only the room knows: how clean it is, and whether it is out of
-- order. Whether a guest is in it is NOT stored here: that is "a
-- reservation of this room is in-house", and a second copy would drift
-- (ADR 0024). The one status a screen shows is worked out on reading.
--
-- The CHECK on housekeeping_status is paired with
-- ROOM_HOUSEKEEPING_STATUSES in
--   packages/accommodation/src/infrastructure/db/tables/rooms.ts
-- Adding a state (per ADR 0012) means updating that constant and this
-- CHECK, in a new migration.
--
-- The length limit on the reason is paired with
-- ROOM_OUT_OF_ORDER_REASON_MAX_LENGTH in
--   packages/accommodation/src/domain/room.ts
alter table app.rooms
  add column housekeeping_status text not null default 'clean'
    constraint rooms_housekeeping_status_check
    check (housekeeping_status in ('clean', 'inspected', 'dirty')),

  -- Set together while the room is out of order, empty otherwise.
  -- `out_of_order_by` is the signed-in user or SYSTEM_ACTOR_ID; no FK,
  -- as on room_reservations.created_by.
  add column out_of_order_since timestamptz,
  add column out_of_order_reason text,
  add column out_of_order_by uuid,

  add constraint rooms_out_of_order_consistency_check
    check (
      (out_of_order_since is null and out_of_order_reason is null and out_of_order_by is null)
      or (
        out_of_order_since is not null
        and out_of_order_by is not null
        and out_of_order_reason is not null
        and out_of_order_reason = btrim(out_of_order_reason, E' \t\n\r')
        and char_length(out_of_order_reason) between 1 and 200
      )
    );

-- ============================================================================
-- app.room_reservations: in the house, and gone
-- ============================================================================

-- Two more statuses, in the frontend's own strings. `in-house` holds
-- the room; `checked-out` is final and does not. Paired with
-- RESERVATION_STATUSES in
--   packages/accommodation/src/infrastructure/db/tables/room-reservations.ts
alter table app.room_reservations
  drop constraint room_reservations_status_check,
  add constraint room_reservations_status_check
    check (status in ('booked', 'confirmed', 'in-house', 'checked-out', 'cancelled', 'no-show')),

  add column checked_in_at timestamptz,
  add column checked_out_at timestamptz,

  -- The two moments are set exactly when the status says so.
  add constraint room_reservations_stay_consistency_check
    check (
      case status
        when 'in-house' then checked_in_at is not null and checked_out_at is null
        when 'checked-out' then
          checked_in_at is not null and checked_out_at is not null
          and checked_out_at >= checked_in_at
        else checked_in_at is null and checked_out_at is null
      end
    ),

  -- A guest in the house holds the room like a reservation does. The
  -- list of statuses is paired with HOLDING_STATUSES in
  --   packages/accommodation/src/domain/reservation.ts
  -- An exclusion constraint cannot be altered, so it is replaced. No
  -- row can violate the new one: no reservation is `in-house` yet.
  drop constraint room_reservations_no_double_hold,
  add constraint room_reservations_no_double_hold
    exclude using gist (
      room_id with =,
      daterange(arrival, departure, '[)') with &&
    )
    where (status in ('booked', 'confirmed', 'in-house'));

-- One guest in a room. The exclusion constraint above knows dates, not
-- the present: a guest who stays past the departure date is still in
-- the room, and by the dates alone it would be free for the next one.
-- This index is what refuses a second guest checked into it.
create unique index room_reservations_one_guest_per_room
  on app.room_reservations (tenant_id, room_id)
  where status = 'in-house';

-- "Who is in the house", for the front desk.
create index room_reservations_tenant_unit_in_house_idx
  on app.room_reservations (tenant_id, business_unit_id)
  where status = 'in-house';

-- "The stays of this room", for the room's own page.
create index room_reservations_tenant_room_arrival_idx
  on app.room_reservations (tenant_id, room_id, arrival);

-- Check-in and check-out write their moment. The guest, the dates and
-- the price stay as they were agreed.
grant update (checked_in_at, checked_out_at)
  on app.room_reservations to app_user, app_service;
