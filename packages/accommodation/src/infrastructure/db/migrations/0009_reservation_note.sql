-- A reservation's note can be changed after the reservation is made
-- (docs/modules/accommodation.md, "Correcting the guest"; ADR 0024,
-- "Changing a stay").
--
-- `requests` is the note: what the guest asked for or said, in words.
-- Until now it was written with the reservation and never again: the
-- application had no right to update the column (migration 0008 lists
-- what it may write of a reservation). It may now.
--
-- No new constraint is needed. room_reservations_requests_check of
-- migration 0000 (trimmed, 1 to 500 characters, or null) applies to an
-- update as it does to an insert.
--
-- Whether a reservation may still be changed (not one that is checked
-- out, cancelled or a no-show) is the service's rule, as it is for the
-- guest's name: erasing a guest's personal data from a stay that is
-- over will have to write this column too.

grant update (requests) on app.room_reservations to app_user, app_service;
