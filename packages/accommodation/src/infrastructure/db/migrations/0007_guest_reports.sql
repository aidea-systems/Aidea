-- The reports of a stay's guests to eVisitor (ADR 0027, decision 6;
-- docs/modules/accommodation.md, "Reporting guests").
--
-- A guest's arrival is reported once the stay has been checked in, and
-- the departure once it has been checked out and the arrival was
-- accepted. Each report is made after the commit of what caused it,
-- through a port; anything but "accepted" leaves it pending, with the
-- attempt counted and the reason kept. Whether a report is due is
-- worked out from the stay, not stored: only what came back is.
--
-- `registration_mode` says which implementation of the port answered:
-- `simulated` is the only one, and a guest reported by it was reported
-- to nobody. Paired with GUEST_REGISTRATION_MODES in
--   packages/accommodation/src/domain/guest-registration.ts
-- Adding a mode (ADR 0012): update that list, and a migration that
-- recreates the CHECK below.

alter table app.stay_guests
  add column registration_mode text
    constraint stay_guests_registration_mode_check
    check (registration_mode is null or registration_mode in ('simulated')),
  add column arrival_reported_at timestamptz,
  add column arrival_report_attempts integer not null default 0
    constraint stay_guests_arrival_report_attempts_check check (arrival_report_attempts >= 0),
  -- What the last refused or failed attempt said. Text from the port,
  -- never a guest's particulars.
  add column arrival_report_error text
    constraint stay_guests_arrival_report_error_check
    check (arrival_report_error is null or char_length(arrival_report_error) between 1 and 500),
  add column departure_reported_at timestamptz,
  add column departure_report_attempts integer not null default 0
    constraint stay_guests_departure_report_attempts_check check (departure_report_attempts >= 0),
  add column departure_report_error text
    constraint stay_guests_departure_report_error_check
    check (departure_report_error is null or char_length(departure_report_error) between 1 and 500),
  -- A departure is reported only for an arrival that was accepted.
  add constraint stay_guests_departure_after_arrival_check
    check (departure_reported_at is null or arrival_reported_at is not null),
  -- A report that was accepted was made by some mode.
  add constraint stay_guests_reported_has_mode_check
    check (arrival_reported_at is null or registration_mode is not null),
  -- The number is erased only once the departure was reported. The
  -- reverse does not hold: erasing is a separate write of the same step.
  add constraint stay_guests_erased_after_departure_check
    check (document_erased_at is null or departure_reported_at is not null);
