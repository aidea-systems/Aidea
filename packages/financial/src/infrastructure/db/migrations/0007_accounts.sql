-- Domain entity: app.accounts (chart of accounts).
--
-- Hierarchical, per-LegalEntity chart. Real charts of accounts are trees;
-- Croatian accounting uses a numeric coding system where the first digit is
-- the top-level category (1=assets, 2=liabilities, 4=revenue, 6=expenses).
-- See docs/domain-model.md "Account" for the prose model.
--
-- Account is per-LegalEntity, not per-tenant. The unique constraint on `code`
-- is `(legal_entity_id, code)` — different LegalEntities under one tenant
-- have independent charts. RLS adds tenant_id filtering underneath.
--
-- Hierarchy: parent_id is a nullable self-FK. Immediate-mode (no DEFERRABLE),
-- not a bootstrap pair — children are inserted after parents and the FK
-- check fires per statement. Deferrable FKs are reserved for bootstrap
-- atomicity (legal_entities.base_party_id ↔ parties.legal_entity_id);
-- hierarchical FKs stay immediate-mode and rely on insert ordering.
--
-- Cross-row "parent must share legal_entity_id" invariant: enforced by a
-- composite FK from (parent_id, legal_entity_id) to (id, legal_entity_id),
-- backed by a UNIQUE (id, legal_entity_id) index. The composite FK enforces
-- both that the parent row exists AND that it shares the legal_entity_id;
-- a separate single-column FK on parent_id would be redundant since the
-- composite FK implies single-column reference validity by definition.
-- Future contributors: do not "fix" this by adding a redundant single-column
-- FK back. The composite alone is sufficient and strictly cheaper.
--
-- account_type and normal_balance are coupled. The five accounting categories
-- have a fixed normal-balance partition: asset/expense are debit-normal;
-- liability/equity/revenue are credit-normal. We store normal_balance
-- redundantly per the domain model (it's queried constantly and derivability
-- is brittle), so a cross-field CHECK enforces the coupling at the schema
-- layer. The application layer derives normal_balance via normalBalanceFor()
-- before insert; the DB CHECK is the backstop.
--
-- CHECK comments document the migration coupling per ADR 0012.

-- -----------------------------------------------------------------------------
-- app.accounts
-- -----------------------------------------------------------------------------

create table app.accounts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),
  legal_entity_id uuid not null references app.legal_entities(id),
  code text not null,
  name text not null,
  -- parent_id: nullable, immediate-mode self-FK is added below as a composite
  -- FK to (id, legal_entity_id) so the same-LegalEntity invariant is enforced
  -- at the DB layer.
  parent_id uuid,
  account_type text not null,
  normal_balance text not null,
  is_postable boolean not null default true,
  currency text,
  description text,
  is_active boolean not null default true,
  deactivated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- The account_type CHECK is paired with the AccountType union in
  -- @bi/financial/domain/account.ts. Adding a new account_type requires:
  --   1. Update AccountType union in domain types and Drizzle schema.
  --   2. New migration that drops and recreates this CHECK with the new value.
  --   3. Verify the cross-field CHECK below still expresses the correct
  --      type→normal_balance coupling for the new value.
  -- All must land in the same change set. See ADR 0012.
  constraint accounts_account_type_check
    check (account_type in ('asset', 'liability', 'equity', 'revenue', 'expense')),

  -- The normal_balance CHECK is paired with the NormalBalance union in
  -- @bi/financial/domain/account.ts. Adding a new normal_balance value requires:
  --   1. Update NormalBalance union in domain types and Drizzle schema.
  --   2. New migration that drops and recreates this CHECK with the new value.
  --   3. Verify the cross-field CHECK below still expresses the correct coupling.
  -- All must land in the same change set. See ADR 0012.
  constraint accounts_normal_balance_check
    check (normal_balance in ('debit', 'credit')),

  -- Cross-field coupling. Asset/expense are debit-normal; liability/equity/
  -- revenue are credit-normal. This is fundamental to double-entry accounting;
  -- storing normal_balance redundantly per the domain model is only safe if
  -- the redundancy is enforced. The application layer derives normal_balance
  -- via normalBalanceFor() in @bi/financial/domain/account.ts; this CHECK is
  -- the backstop. Both must list the same partition.
  --
  -- If a future account_type breaks this dichotomy (highly unlikely; the five
  -- categories are an accounting standard), this CHECK must be updated as
  -- part of the migration that introduces the new type, alongside the
  -- normalBalanceFor switch in the domain module.
  constraint accounts_type_balance_coupling_check
    check (
      (account_type in ('asset', 'expense') and normal_balance = 'debit')
      or (account_type in ('liability', 'equity', 'revenue') and normal_balance = 'credit')
    ),

  -- The currency CHECK is paired with the Currency type in @bi/core
  -- (CURRENCY_EXPONENTS in packages/core/src/values/currency.ts). Mirrors
  -- the same CHECK on legal_entities.default_currency. Nullable here:
  -- null = multi-currency account, set = currency-pinned. Adding a new
  -- currency requires:
  --   1. Add the code to CURRENCY_EXPONENTS.
  --   2. New migration that drops and recreates this CHECK and the
  --      legal_entities.default_currency CHECK with the new value.
  -- See ADR 0012.
  constraint accounts_currency_check
    check (currency is null or currency in ('EUR', 'USD', 'HRK', 'GBP', 'CHF'))
);

-- The composite UNIQUE on (id, legal_entity_id) backs the composite FK
-- below. id alone is the primary key (and therefore unique), so this index
-- is redundant for uniqueness purposes — but Postgres requires the FK target
-- to be backed by a unique constraint on the exact column tuple, so we
-- declare it explicitly. Documented as such here so future contributors
-- don't drop it as "redundant".
create unique index accounts_id_legal_entity_unique
  on app.accounts (id, legal_entity_id);

-- Composite FK: parent_id must reference an account in the SAME legal_entity.
-- Immediate-mode (default; no DEFERRABLE) per the hierarchical-FK convention.
-- This is the sole FK on parent_id; a separate single-column FK on parent_id
-- alone would be redundant.
alter table app.accounts
  add constraint accounts_parent_fk
  foreign key (parent_id, legal_entity_id)
  references app.accounts(id, legal_entity_id);

-- -----------------------------------------------------------------------------
-- Indexes.
-- -----------------------------------------------------------------------------

create index accounts_tenant_id_idx
  on app.accounts (tenant_id);

create index accounts_legal_entity_id_idx
  on app.accounts (legal_entity_id);

-- Per-LegalEntity uniqueness on code. The chart-of-accounts code uniqueness
-- invariant from docs/domain-model.md.
create unique index accounts_legal_entity_code_unique
  on app.accounts (legal_entity_id, code);

-- For "find children of this account" tree-walk queries (1.3b territory).
-- Pre-create now since the index is cheap and the supporting queries land
-- in the next session.
create index accounts_legal_entity_parent_idx
  on app.accounts (legal_entity_id, parent_id);

-- For "all revenue accounts" / "all asset accounts" filter queries on the
-- listing endpoint.
create index accounts_legal_entity_account_type_idx
  on app.accounts (legal_entity_id, account_type);

-- -----------------------------------------------------------------------------
-- RLS — tenant isolation.
-- -----------------------------------------------------------------------------
-- Tenant-scoped table. Two-argument current_setting per ADR 0010: an unset
-- GUC yields NULL (no rows), not an error.

alter table app.accounts enable row level security;

create policy tenant_isolation on app.accounts
  for all to app_user
  using (tenant_id = current_setting('app.current_tenant_id', true)::uuid)
  with check (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

grant select, insert, update on app.accounts to app_user, app_service;
-- No DELETE per ADR 0009 (no hard deletes; deactivation via is_active).
