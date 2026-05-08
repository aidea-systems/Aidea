-- Backfill: composite UNIQUE on app.bank_accounts(id, legal_entity_id).
--
-- Same intent as accounts_id_legal_entity_unique (0007) and
-- parties_id_legal_entity_unique (0010). Required by Postgres so that
-- future composite FKs of the form
--   foreign key (legal_entity_id, bank_account_id) → bank_accounts(legal_entity_id, id)
-- have a unique target on the exact column tuple. id alone is the primary
-- key (and therefore unique), so this index is redundant for uniqueness
-- purposes — but the FK target must be backed by a unique constraint on
-- the exact column tuple. Documented as such here so future contributors
-- don't drop it as "redundant".
--
-- First consumer: transaction_legs (migration 0015), which enforces a
-- "TransactionLeg.bank_account_id must belong to the same LegalEntity as
-- the leg's parent Transaction" invariant via this composite FK
-- (alongside parallel FKs onto accounts and parties).
create unique index bank_accounts_id_legal_entity_unique
  on app.bank_accounts (id, legal_entity_id);
