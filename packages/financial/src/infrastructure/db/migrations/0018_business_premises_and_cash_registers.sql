-- Domain entities: app.business_premises and app.cash_registers, and
-- the foreign key from app.transaction_legs.cash_register_id that
-- migration 0015 left open.
--
-- A business premises is a place of business registered with the tax
-- authority; a cash register is a till inside one. Their codes are the
-- second and third part of a receipt number (1234/POSL1/2), so together
-- they are the fiscal identity of a receipt (ADR 0017). The register is
-- also where physical cash sits. See docs/domain-model.md
-- "BusinessPremises" and "CashRegister" for the prose model.
--
-- The code formats come from Pravilnik o fiskalizaciji računa u krajnjoj
-- potrošnji (NN 153/2025), Privitak 1.
--
-- Neither table knows about business units (the `org` module): the
-- financial core must not depend on it. Which business unit sells from
-- which register is recorded by the module that sells.

-- ============================================================================
-- app.business_premises
-- ============================================================================

create table app.business_premises (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Immutable after creation at the application layer. Plain
  -- single-column FK: it guarantees existence, not same-tenant (FK
  -- checks do not go through RLS). createBusinessPremises enforces
  -- same-tenant by looking the legal entity up under RLS first.
  legal_entity_id uuid not null
    constraint business_premises_legal_entity_fk
    references app.legal_entities(id),

  -- Oznaka poslovnog prostora. Immutable after creation at the
  -- application layer: issued receipts carry it. The format CHECK below
  -- is paired with parseBusinessPremisesCode in
  --   packages/core/src/values/business-premises-code.ts
  -- Changing the format (per ADR 0012) means updating that parser and a
  -- new migration that drops and recreates the CHECK.
  code text not null,

  -- Display name. Stored trimmed. The length limit is paired with
  -- BUSINESS_PREMISES_NAME_MAX_LENGTH in
  --   packages/financial/src/domain/business-premises.ts
  name text not null,

  -- Address, printed on receipts. Four required parts, stored trimmed.
  -- The length limits are paired with the ADDRESS_*_MAX_LENGTH constants
  -- in the same domain file. address_country is ISO 3166-1 alpha-2.
  address_street text not null,
  address_postal_code text not null,
  address_city text not null,
  address_country text not null,

  is_active boolean not null default true,
  deactivated_at timestamptz,

  -- Hosts lifecycle_history (ADR 0013); otherwise free for callers.
  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint business_premises_code_format_check
    check (code ~ '^[0-9A-Za-z]{1,20}$'),

  constraint business_premises_name_check
    check (name = btrim(name, E' \t\n\r') and char_length(name) between 1 and 120),

  constraint business_premises_address_check
    check (
      address_street = btrim(address_street, E' \t\n\r')
      and char_length(address_street) between 1 and 200
      and address_postal_code = btrim(address_postal_code, E' \t\n\r')
      and char_length(address_postal_code) between 1 and 20
      and address_city = btrim(address_city, E' \t\n\r')
      and char_length(address_city) between 1 and 100
      and address_country ~ '^[A-Z]{2}$'
    ),

  -- is_active and deactivated_at move together (ADR 0009).
  constraint business_premises_deactivation_consistency_check
    check (is_active = (deactivated_at is null))
);

-- One code per legal entity, counting deactivated premises. The law
-- requires uniqueness per taxpayer; lower() additionally keeps POSL1 and
-- posl1 from coexisting. tenant_id leads per CLAUDE.md, and this index
-- also serves "the premises of this legal entity".
create unique index business_premises_legal_entity_code_unique
  on app.business_premises (tenant_id, legal_entity_id, lower(code));

-- Composite-FK target on (id, legal_entity_id): lets cash_registers
-- require that a register's legal entity is its premises' legal entity.
create unique index business_premises_id_legal_entity_unique
  on app.business_premises (id, legal_entity_id);

alter table app.business_premises enable row level security;

create policy tenant_isolation on app.business_premises
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.business_premises to app_user, app_service;
-- No DELETE per ADR 0009: premises are deactivated, never deleted.

-- ============================================================================
-- app.cash_registers
-- ============================================================================

create table app.cash_registers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Denormalized from the premises, like transaction_legs.legal_entity_id:
  -- every composite FK into and out of this table needs it. The service
  -- copies it from the premises; the composite FK below rejects a
  -- mismatch.
  legal_entity_id uuid not null,

  business_premises_id uuid not null,

  -- Oznaka naplatnog uređaja. Immutable after creation at the
  -- application layer. text, not a number: up to 20 digits, and an
  -- identifier, not a quantity. The format CHECK below is paired with
  -- parseCashRegisterCode in
  --   packages/core/src/values/cash-register-code.ts
  code text not null,

  -- Display name. Stored trimmed. The length limit is paired with
  -- CASH_REGISTER_NAME_MAX_LENGTH in
  --   packages/financial/src/domain/cash-register.ts
  name text not null,

  -- The currency CHECK is paired with CURRENCY_EXPONENTS in
  --   packages/core/src/values/currency.ts
  -- and mirrors the CHECKs on legal_entities, accounts, bank_accounts
  -- and transactions. Adding a currency recreates all of them (ADR 0012).
  currency text not null
    constraint cash_registers_currency_check
    check (currency in ('EUR', 'USD', 'HRK', 'GBP', 'CHF')),

  -- The ledger account the register's cash is posted to. Nullable: a
  -- register can exist before the chart of accounts is mapped.
  linked_account_id uuid,

  is_active boolean not null default true,
  deactivated_at timestamptz,

  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- No opening_balance column, on purpose: the float a shift starts
  -- with belongs to the shift (the till module), and the cash in a
  -- register is the balance of its ledger legs.

  constraint cash_registers_code_format_check
    check (code ~ '^[1-9][0-9]{0,19}$'),

  constraint cash_registers_name_check
    check (name = btrim(name, E' \t\n\r') and char_length(name) between 1 and 120),

  constraint cash_registers_deactivation_consistency_check
    check (is_active = (deactivated_at is null)),

  -- "Premises exists" and "register's legal entity is the premises'
  -- legal entity" in one FK, via business_premises_id_legal_entity_unique.
  constraint cash_registers_premises_in_legal_entity_fk
    foreign key (business_premises_id, legal_entity_id)
    references app.business_premises(id, legal_entity_id),

  -- Same-legal-entity invariant for the linked account when set. MATCH
  -- SIMPLE skips the FK while linked_account_id is null. Backed by
  -- accounts_id_legal_entity_unique (migration 0007).
  constraint cash_registers_linked_account_in_legal_entity_fk
    foreign key (legal_entity_id, linked_account_id)
    references app.accounts(legal_entity_id, id) match simple
);

-- One code per premises, counting deactivated registers (the law:
-- unique within one business premises). Also serves "the registers of
-- this premises".
create unique index cash_registers_premises_code_unique
  on app.cash_registers (tenant_id, business_premises_id, code);

-- Composite-FK target on (id, legal_entity_id) for transaction_legs.
create unique index cash_registers_id_legal_entity_unique
  on app.cash_registers (id, legal_entity_id);

create index cash_registers_tenant_legal_entity_idx
  on app.cash_registers (tenant_id, legal_entity_id);

alter table app.cash_registers enable row level security;

create policy tenant_isolation on app.cash_registers
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.cash_registers to app_user, app_service;
-- No DELETE per ADR 0009: registers are deactivated, never deleted.

-- ============================================================================
-- app.transaction_legs.cash_register_id gains its foreign key
-- ============================================================================
--
-- Migration 0015 created the column without a constraint because this
-- table did not exist. Same shape as the party and bank-account FKs on
-- that table: composite with legal_entity_id, MATCH SIMPLE so legs
-- without a register are unaffected.
--
-- If any existing leg names a register that does not exist, this
-- statement fails and the migration stops. That is intended: such a row
-- is wrong data and must be looked at, not silently accepted. Until now
-- the posting service refused the column, so only hand-inserted rows
-- can carry one.
alter table app.transaction_legs
  add constraint transaction_legs_cash_register_in_legal_entity_fk
    foreign key (legal_entity_id, cash_register_id)
    references app.cash_registers(legal_entity_id, id) match simple;

-- Partial, like the party and bank-account indexes: most legs name no
-- register. Serves "all legs of this cash register" (reconciliation).
create index transaction_legs_tenant_le_cash_register_partial_idx
  on app.transaction_legs (tenant_id, legal_entity_id, cash_register_id)
  where cash_register_id is not null;
