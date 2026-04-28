-- Domain entities: app.legal_entities and app.parties.
--
-- These two tables are created together because a LegalEntity and its
-- self-Party are bootstrapped atomically (docs/domain-model.md, ADR 0012).
-- Every LegalEntity has exactly one Party of type 'self' that represents
-- it as counterparty in external-facing data; the self-Party cannot exist
-- standalone, and the LegalEntity cannot exist without it.
--
-- The bidirectional non-nullable FKs (legal_entities.base_party_id ->
-- parties.id, parties.legal_entity_id -> legal_entities.id) would form a
-- bootstrap deadlock under default constraint timing. Both FKs are
-- declared DEFERRABLE INITIALLY DEFERRED so that within a single
-- transaction the application can insert one row, then the other, then
-- have both FKs validated together at COMMIT.
--
-- The application's only sanctioned entry point for creating these rows
-- is `createLegalEntity` in @bi/financial. The DB does not enforce
-- "self-Party only via the bootstrap" — that's an application-layer
-- convention, documented at the service.

-- -----------------------------------------------------------------------------
-- app.legal_entities
-- -----------------------------------------------------------------------------

create table app.legal_entities (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),
  name text not null,
  oib text not null,
  vat_id jsonb,
  fiscal_year_start jsonb not null default '{"month": 1, "day": 1}'::jsonb,
  default_currency text not null default 'EUR',
  -- base_party_id FK is added after both tables exist (deferrable, see below).
  base_party_id uuid not null,
  is_active boolean not null default true,
  deactivated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint legal_entities_oib_length_check check (length(oib) = 11),
  -- The default_currency CHECK is paired with the Currency type in
  -- packages/core/src/values/currency.ts. Adding a new currency requires:
  --   1. Add the code to CURRENCY_EXPONENTS in the Currency module.
  --   2. New migration that drops and recreates this CHECK with the new value.
  -- Both must land in the same change set. See ADR 0012.
  constraint legal_entities_default_currency_check
    check (default_currency in ('EUR', 'USD', 'HRK', 'GBP', 'CHF')),
  constraint legal_entities_vat_id_shape
    check (vat_id is null or (vat_id ? 'country' and vat_id ? 'value')),
  constraint legal_entities_fiscal_year_start_shape
    check (fiscal_year_start ? 'month' and fiscal_year_start ? 'day')
);

create unique index legal_entities_tenant_oib_unique
  on app.legal_entities (tenant_id, oib);

create unique index legal_entities_tenant_vat_id_unique
  on app.legal_entities (tenant_id, (vat_id->>'country'), (vat_id->>'value'))
  where vat_id is not null;

create index legal_entities_tenant_id_idx
  on app.legal_entities (tenant_id);

-- -----------------------------------------------------------------------------
-- app.parties
-- -----------------------------------------------------------------------------

create table app.parties (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),
  -- legal_entity_id FK is added after both tables exist (deferrable, see below).
  legal_entity_id uuid not null,
  type text not null,
  legal_name text not null,
  display_name text not null,
  tax_ids jsonb not null default '[]'::jsonb,
  addresses jsonb not null default '[]'::jsonb,
  bank_accounts jsonb not null default '[]'::jsonb,
  contacts jsonb not null default '[]'::jsonb,
  relationships jsonb not null default '{"is_customer": false, "is_supplier": false, "is_employee": false, "is_tax_authority": false, "is_bank": false, "is_self": false}'::jsonb,
  metadata jsonb not null default '{}'::jsonb,
  is_active boolean not null default true,
  deactivated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- The type CHECK is paired with the PartyType discriminator in
  -- docs/domain-model.md (Party section). Adding a new party type requires:
  --   1. Update the PartyType union in @bi/financial/domain/party.ts.
  --   2. New migration that drops and recreates this CHECK with the new value.
  -- Both must land in the same change set. See ADR 0012.
  constraint parties_type_check
    check (type in ('company', 'individual', 'government', 'self')),
  constraint parties_relationships_shape
    check (relationships ? 'is_self')
);

-- Exactly one self-Party per LegalEntity. Non-self parties have no
-- corresponding constraint here; uniqueness across non-self parties
-- (e.g. by OIB) lands in Session 1.2 alongside full Party CRUD, where
-- it can be designed properly (likely a normalized child table).
create unique index parties_legal_entity_self_unique
  on app.parties (legal_entity_id, type)
  where type = 'self';

create index parties_tenant_id_idx
  on app.parties (tenant_id);

create index parties_legal_entity_id_idx
  on app.parties (legal_entity_id);

-- -----------------------------------------------------------------------------
-- Deferrable bidirectional FKs.
-- -----------------------------------------------------------------------------

alter table app.legal_entities
  add constraint legal_entities_base_party_fk
  foreign key (base_party_id) references app.parties(id)
  deferrable initially deferred;

alter table app.parties
  add constraint parties_legal_entity_fk
  foreign key (legal_entity_id) references app.legal_entities(id)
  deferrable initially deferred;

-- -----------------------------------------------------------------------------
-- RLS - tenant isolation.
-- -----------------------------------------------------------------------------
-- Tenant-scoped tables. Two-argument current_setting form per ADR 0010 /
-- migration 0003: an unset GUC must yield "no rows", not an error, so that
-- queries outside a withTenantTx frame fail closed cleanly.

alter table app.legal_entities enable row level security;

create policy tenant_isolation on app.legal_entities
  for all to app_user
  using (tenant_id = current_setting('app.current_tenant_id', true)::uuid)
  with check (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

grant select, insert, update on app.legal_entities to app_user, app_service;

alter table app.parties enable row level security;

create policy tenant_isolation on app.parties
  for all to app_user
  using (tenant_id = current_setting('app.current_tenant_id', true)::uuid)
  with check (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

grant select, insert, update on app.parties to app_user, app_service;
