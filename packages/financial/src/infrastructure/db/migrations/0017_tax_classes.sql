-- Domain entity: app.tax_classes.
--
-- A tax class is a named combination of the tax rates that can sit
-- inside a selling price: VAT (PDV) and, for drinks served in hospitality
-- venues, the local consumption tax (porez na potrošnju). Whatever the
-- till sells carries a tax class, and the class says how a price that
-- includes tax is split into the net amount and the taxes. See
-- docs/domain-model.md "TaxClass" for the prose model and ADR 0020 for
-- the representation of a rate and the split rule.
--
-- Rates are data, per legal entity. Nothing in code names a rate.

create table app.tax_classes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- The company whose rates these are. Immutable after creation at the
  -- application layer. Plain single-column FK, like every other
  -- reference to legal_entities: it guarantees existence, not that the
  -- legal entity is in the same tenant (FK checks do not go through
  -- RLS). createTaxClass enforces same-tenant by looking the legal
  -- entity up under RLS before inserting.
  legal_entity_id uuid not null
    constraint tax_classes_legal_entity_fk
    references app.legal_entities(id),

  -- Display name, e.g. "Piće" or "Hrana". Stored trimmed. The length
  -- limit is paired with TAX_CLASS_NAME_MAX_LENGTH in
  --   packages/financial/src/domain/tax-class.ts
  -- Changing it (per ADR 0012) means updating that constant and a new
  -- migration that drops and recreates tax_classes_name_check.
  name text not null,

  -- Rates in basis points (ADR 0020): 2500 is 25%, 300 is 3%. Whole
  -- numbers only, so `integer`, never numeric or float. 0 means the tax
  -- is not charged.
  --
  -- The upper bound in both CHECKs below is paired with BASIS_POINTS_MAX
  -- in
  --   packages/core/src/values/basis-points.ts
  -- Changing it (per ADR 0012) means updating that constant and a new
  -- migration that drops and recreates both CHECKs.
  vat_rate_bp integer not null,
  consumption_tax_rate_bp integer not null default 0,

  is_active boolean not null default true,
  deactivated_at timestamptz,

  -- Hosts lifecycle_history (ADR 0013) and rate_history (one entry per
  -- change of a rate); otherwise free for callers.
  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Callers trim before writing; a name with surrounding whitespace, an
  -- empty name or one over the limit is a bug upstream and fails loudly.
  constraint tax_classes_name_check
    check (name = btrim(name, E' \t\n\r') and char_length(name) between 1 and 120),

  constraint tax_classes_vat_rate_bp_check
    check (vat_rate_bp between 0 and 10000),

  constraint tax_classes_consumption_tax_rate_bp_check
    check (consumption_tax_rate_bp between 0 and 10000),

  -- is_active and deactivated_at move together (ADR 0009): an active row
  -- has no deactivation time, an inactive row has one.
  constraint tax_classes_deactivation_consistency_check
    check (is_active = (deactivated_at is null))
);

-- One name per legal entity, ignoring letter case, and counting
-- deactivated classes, so a reactivated class cannot collide. Two
-- companies of one owner may each have a class called "Piće".
-- tenant_id leads per CLAUDE.md; this index also serves "the classes of
-- this legal entity", which is the only list query. lower() follows the
-- database locale, which handles Croatian letters.
create unique index tax_classes_legal_entity_name_unique
  on app.tax_classes (tenant_id, legal_entity_id, lower(name));

-- Composite-FK target on (id, legal_entity_id), mirroring
-- accounts_id_legal_entity_unique and its siblings. Lets a table that
-- refers to a tax class (an article in the catalog) enforce "same legal
-- entity" with a composite foreign key.
create unique index tax_classes_id_legal_entity_unique
  on app.tax_classes (id, legal_entity_id);

-- RLS: standard tenant-isolation pattern, in the form required since
-- migration 0016: two-argument current_setting (an unset GUC yields
-- NULL) wrapped in nullif (a GUC left empty by an earlier transaction on
-- the same connection also yields NULL). No context, no rows.
alter table app.tax_classes enable row level security;

create policy tenant_isolation on app.tax_classes
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.tax_classes to app_user, app_service;
-- No DELETE per ADR 0009: tax classes are deactivated, never deleted.
