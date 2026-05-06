-- Backfill: composite UNIQUE on app.parties(id, legal_entity_id).
--
-- Same intent as accounts_id_legal_entity_unique in 0007. Required by
-- Postgres so that future composite FKs of the form
--   foreign key (legal_entity_id, party_id) → parties(legal_entity_id, id)
-- have a unique target on the exact column tuple. id alone is the primary
-- key (and therefore unique), so this index is redundant for uniqueness
-- purposes — but the FK target must be backed by a unique constraint on
-- the exact column tuple. Documented as such here so future contributors
-- don't drop it as "redundant".
--
-- First consumer: bank_accounts (migration 0011), which enforces a
-- "BankAccount.party_id must belong to the same LegalEntity as the
-- BankAccount" invariant via this composite FK.
create unique index parties_id_legal_entity_unique
  on app.parties (id, legal_entity_id);
