-- Changing a stay (ADR 0024, "Changing a stay"; docs/modules/
-- accommodation.md, "Changing the dates" and "Correcting the guest").
--
-- Until now the application could write a reservation's status, its
-- room, the two moments of its stay and its metadata. It may now also
-- write the dates, and of the guest the name, the contact and the
-- number of adults and children. Everything else stays as it was made:
-- the room type, the rate plan, the price per night, the channel, the
-- number.
--
-- No new constraint is needed for the new values themselves. The ones
-- of migrations 0000 and 0001 are on the table and apply to an update
-- as they do to an insert:
--   room_reservations_dates_check        departure after arrival, at most 365 nights
--   room_reservations_guests_check       at least one adult, no negative child
--   room_reservations_guest_name_check   and _guest_contact_check
--   room_reservations_no_double_hold     no room held twice for one night

grant update (arrival, departure, guest_name, guest_email, guest_phone, adults, children)
  on app.room_reservations to app_user, app_service;

-- Two rules about the dates that hold for anyone, also around the
-- application:
--
--   - The dates of a reservation that is checked out, cancelled or a
--     no-show never change. A stay that ended was invoiced for its
--     nights.
--   - The arrival does not change once the guest has been checked in.
--     It is the day they came: the bill starts from it and it was
--     reported to the register of guests.
--
-- Only the dates. The guest's name and contact on a reservation that is
-- over can still be written by a role that has the grant, because the
-- erasure of personal data will need to (ADR 0009, "Deletion"); the
-- services refuse it.
--
-- SECURITY INVOKER with a pinned search_path, the form of
-- app.check_transaction_balance (financial migration 0015). A BEFORE
-- trigger: it looks at the row as it was.
create function app.refuse_change_of_settled_stay_dates()
returns trigger
language plpgsql
security invoker
set search_path = app, pg_catalog
as $$
begin
  if new.arrival is not distinct from old.arrival
     and new.departure is not distinct from old.departure then
    return new;
  end if;
  if old.status in ('checked-out', 'cancelled', 'no-show') then
    raise exception 'Reservation % is % and its dates cannot be changed', old.id, old.status
      using errcode = '23000', constraint = 'room_reservations_final_dates_immutable';
  end if;
  if old.checked_in_at is not null and new.arrival is distinct from old.arrival then
    raise exception 'Reservation % has been checked in and its arrival cannot be changed', old.id
      using errcode = '23000', constraint = 'room_reservations_arrival_fixed_after_check_in';
  end if;
  return new;
end;
$$;

create trigger room_reservations_settled_dates
  before update on app.room_reservations
  for each row
  execute function app.refuse_change_of_settled_stay_dates();
