-- Domain entity: app.bank_accounts.
--
-- Our own bank accounts (where money sits), distinct from the BankAccountInfo
-- jsonb on app.parties (counterparty info for outgoing payments). For self-
-- Parties, the parties.bank_accounts jsonb mirrors entries here; the canonical
-- representation of *our* accounts is bank_accounts. See docs/domain-model.md
-- "BankAccount" for the prose model.
--
-- Cross-row invariants enforced by composite FKs:
--   - party_id must belong to the same legal_entity_id as this bank_account.
--   - linked_account_id, when set, must belong to the same legal_entity_id.
-- Both target (legal_entity_id, id) tuples on parties (added in 0010) and
-- accounts (added in 0007). MATCH SIMPLE on the linked-account FK so the
-- composite is skipped when linked_account_id IS NULL while legal_entity_id
-- remains required (MATCH FULL would require both columns null or both set,
-- which is the wrong semantic).
--
-- IBAN uniqueness is unconditional within a tenant: deactivated rows still
-- lock their IBAN. The forward-only fix if real operational pressure shows up
-- is to drop and recreate as partial-on-active. See backlog.
--
-- opening_balance is bigint with no CHECK on sign — overdraft accounts can
-- have negative starting balances. Posting this as an opening Transaction is
-- deferred to Phase 2 (when Transaction/TransactionLeg lands); the column
-- exists now so service layer can persist the value. See backlog.
--
-- adapter_config is plain jsonb; encryption-at-rest is deferred until a
-- secrets manager is in place. See backlog.

-- -----------------------------------------------------------------------------
-- app.bank_accounts
-- -----------------------------------------------------------------------------

create table app.bank_accounts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),
  legal_entity_id uuid not null references app.legal_entities(id),
  party_id uuid not null,
  iban text not null,
  swift text,
  bank_name text not null,
  -- The currency CHECK is paired with the Currency type in @bi/core
  -- (CURRENCY_EXPONENTS in packages/core/src/values/currency.ts). Mirrors
  -- the same CHECK on accounts.currency and legal_entities.default_currency.
  -- Non-null here: bank accounts are always currency-pinned (a single bank
  -- account holds a single currency). Adding a new currency requires:
  --   1. Add the code to CURRENCY_EXPONENTS.
  --   2. New migration that drops and recreates this CHECK with the new value
  --      alongside the parallel CHECKs on accounts and legal_entities.
  -- See ADR 0012.
  currency text not null
    constraint bank_accounts_currency_check
    check (currency in ('EUR', 'USD', 'HRK', 'GBP', 'CHF')),
  linked_account_id uuid,
  is_active boolean not null default true,
  deactivated_at timestamptz,
  -- Plain jsonb in 1.4. Encryption-at-rest deferred to a future session
  -- once a secrets manager is in place. See backlog.
  adapter_config jsonb not null default '{}'::jsonb,
  -- Negative values allowed (overdraft accounts). Posting this as an opening
  -- Transaction is deferred to Phase 2; see backlog.
  opening_balance bigint not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Same-LegalEntity invariant for party_id. Composite target requires the
  -- unique index on parties (added in 0010).
  constraint bank_accounts_party_in_legal_entity_fk
    foreign key (legal_entity_id, party_id)
    references app.parties(legal_entity_id, id),

  -- Same-LegalEntity invariant for linked_account_id when set. MATCH SIMPLE
  -- (default) so the composite FK is skipped when linked_account_id IS NULL
  -- while legal_entity_id remains required.
  constraint bank_accounts_linked_account_in_legal_entity_fk
    foreign key (legal_entity_id, linked_account_id)
    references app.accounts(legal_entity_id, id) match simple
);

-- -----------------------------------------------------------------------------
-- Uniques and indexes.
-- -----------------------------------------------------------------------------

-- Tenant + IBAN unconditional unique. Deactivated rows lock their IBAN; this
-- is a deliberate choice for one unambiguous historical truth per tenant.
create unique index bank_accounts_tenant_iban_unique
  on app.bank_accounts (tenant_id, iban);

-- Composite indexes leading with tenant_id per CLAUDE.md.
create index bank_accounts_tenant_legal_entity_idx
  on app.bank_accounts (tenant_id, legal_entity_id);
create index bank_accounts_tenant_active_idx
  on app.bank_accounts (tenant_id, is_active);
create index bank_accounts_tenant_party_idx
  on app.bank_accounts (tenant_id, party_id);

-- Trigram search index for ILIKE queries on iban + bank_name. pg_trgm comes
-- from scripts/bootstrap-extensions.sql. Pattern matches parties_name_search_trgm.
create index bank_accounts_search_trgm
  on app.bank_accounts
  using gin (iban gin_trgm_ops, bank_name gin_trgm_ops);

-- -----------------------------------------------------------------------------
-- RLS — tenant isolation.
-- -----------------------------------------------------------------------------
-- Two-argument current_setting per ADR 0010: an unset GUC yields NULL (no
-- rows), not an error.

alter table app.bank_accounts enable row level security;

create policy tenant_isolation on app.bank_accounts
  for all to app_user
  using (tenant_id = current_setting('app.current_tenant_id', true)::uuid)
  with check (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

grant select, insert, update on app.bank_accounts to app_user, app_service;
-- No DELETE per ADR 0009 (no hard deletes; deactivation via is_active).
