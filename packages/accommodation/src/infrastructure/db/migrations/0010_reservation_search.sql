-- Finding any stay (docs/modules/accommodation.md, "What can be read").
--
-- The reception looks a stay up by the guest's name, across every date
-- and status: a guest who phones about last October's invoice. The
-- search reads the name folded: lower case, and the Croatian letters
-- without their marks, so that "anic" finds "Anić".
--
-- The expression below is paired with GUEST_NAME_FOLD in
--   packages/accommodation/src/infrastructure/repositories/reservation-repository.ts
-- which builds the same expression for the query. The planner uses this
-- index only when the two are the same text: change both, in a new
-- migration that drops and recreates the index.
--
-- The upper-case letters are listed too, so that the fold does not
-- depend on how the database's locale lower-cases them.
--
-- A trigram index cannot lead with tenant_id, like the two the financial
-- module has (parties, bank accounts); the query narrows by business
-- unit first, and row-level security by tenant, as for every read.
-- pg_trgm comes from scripts/bootstrap-extensions.sql.

create index room_reservations_guest_name_search_trgm
  on app.room_reservations
  using gin (
    (translate(lower(guest_name), 'čćžšđČĆŽŠĐ', 'cczsdcczsd')) gin_trgm_ops
  );
