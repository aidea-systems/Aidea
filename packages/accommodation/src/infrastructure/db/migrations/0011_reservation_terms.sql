-- Changing the room type, the rate plan and the price of a reservation
-- that has not arrived (docs/modules/accommodation.md, "Changing the
-- room type, the plan and the price"; ADR 0024, "Changing a stay").
--
-- Until now these three were written with the reservation and never
-- again, so an upgrade at the desk was a cancellation and a new booking
-- under a new number. The application may now write them. The currency
-- of the price stays as it was made: a bill is in one currency.
--
-- No new constraint is needed for the new values themselves. Those of
-- migration 0000 apply to an update as they do to an insert:
--   room_reservations_type_in_business_unit_fk       the type is the venue's
--   room_reservations_room_of_type_fk                the room is of the type, so
--                                                    a new type comes with a room
--                                                    of it in the same statement
--   room_reservations_rate_plan_in_business_unit_fk  the plan is the venue's
--   room_reservations_rate_amount_check              the price is not negative
--   room_reservations_no_double_hold                 no room held twice for one night

grant update (room_type_id, rate_plan_id, rate_amount)
  on app.room_reservations to app_user, app_service;

-- One rule that holds for anyone, also around the application: the room
-- type, the rate plan and the price change only while the reservation
-- has not arrived. From check-in on the nights are sold at the stay's
-- price, and when the stay is over they were invoiced at it. A stay
-- with more than one price is a change to how every bill is worked out,
-- and is not built.
--
-- The two statuses are paired with EXPECTED_STATUSES in
--   packages/accommodation/src/domain/reservation.ts
-- Adding a status that has not arrived yet means a new migration that
-- replaces this function.
--
-- SECURITY INVOKER with a pinned search_path, the form of
-- app.check_transaction_balance (financial migration 0015). A BEFORE
-- trigger: it looks at the row as it was.
create function app.refuse_change_of_settled_stay_terms()
returns trigger
language plpgsql
security invoker
set search_path = app, pg_catalog
as $$
begin
  if new.room_type_id is not distinct from old.room_type_id
     and new.rate_plan_id is not distinct from old.rate_plan_id
     and new.rate_amount is not distinct from old.rate_amount
     and new.rate_currency is not distinct from old.rate_currency then
    return new;
  end if;
  if old.status not in ('booked', 'confirmed') or old.checked_in_at is not null then
    raise exception 'Reservation % is % and its room type, rate plan and price cannot be changed', old.id, old.status
      using errcode = '23000', constraint = 'room_reservations_terms_fixed_after_check_in';
  end if;
  return new;
end;
$$;

create trigger room_reservations_settled_terms
  before update on app.room_reservations
  for each row
  execute function app.refuse_change_of_settled_stay_terms();
