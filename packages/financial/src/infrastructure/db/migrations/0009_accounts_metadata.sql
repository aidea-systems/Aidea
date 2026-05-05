-- Add `metadata` jsonb column to app.accounts.
--
-- Mirrors the parties.metadata column. The lifecycle services
-- (deactivateAccount, reactivateAccount, landing alongside this migration)
-- write `metadata.lifecycle_history` per ADR 0013's lifecycle-history
-- convention; that convention is built on top of a free-form metadata
-- jsonb column, so accounts needs one too. The column is also generally
-- useful for LOB-specific hints (cost-allocation tags, custom dimensions)
-- that don't warrant their own typed columns — same role parties.metadata
-- plays today.
--
-- Additive migration: new column with a default. Existing rows (the
-- 12-account skeleton seeded in 1.3a) get the default '{}'::jsonb on
-- apply; no existing data is rewritten or dropped. NOT NULL is safe
-- because the DEFAULT covers every existing row.

alter table app.accounts
  add column metadata jsonb not null default '{}'::jsonb;
