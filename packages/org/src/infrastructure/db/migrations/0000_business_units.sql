-- Domain entity: app.business_units (org module).
--
-- A business unit is one operating unit of a legal entity that the owner
-- wants to see as a line in the overview: a cafe, a restaurant, a night
-- club. Operational modules work inside a business unit, and are switched
-- on and off per business unit (ADR 0018). See docs/modules/org.md for
-- the prose model.
--
-- This is the first migration of the first module other than `financial`.
-- It is recorded in its own journal table, app.__drizzle_migrations_org,
-- and runs after the financial module's migrations because `org` declares
-- `financial` as a dependency.
--
-- Cross-module reference: legal_entity_id points at app.legal_entities,
-- which belongs to the financial module. A foreign key in this direction
-- is allowed because the dependency is declared (ADR 0018). The financial
-- module must never reference this table.

create table app.business_units (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Immutable after creation at the application layer: the legal entity
  -- fixes whose receipts and whose ledger this unit's activity lands in.
  -- "Moving" a venue to another company is a new business unit.
  --
  -- Plain single-column FK, like bank_accounts.legal_entity_id and every
  -- other reference to legal_entities. It guarantees existence, not that
  -- the legal entity is in the same tenant: FK checks do not go through
  -- RLS. The same-tenant rule is enforced by createBusinessUnit, which
  -- looks the legal entity up under RLS before inserting.
  legal_entity_id uuid not null
    constraint business_units_legal_entity_fk
    references app.legal_entities(id),

  -- Display name. Stored trimmed. The length limit is paired with
  -- BUSINESS_UNIT_NAME_MAX_LENGTH in
  --   packages/org/src/domain/business-unit.ts
  -- Changing it (per ADR 0012) means updating that constant and a new
  -- migration that drops and recreates business_units_name_check.
  name text not null,

  is_active boolean not null default true,
  deactivated_at timestamptz,

  -- Hosts lifecycle_history (ADR 0013); otherwise free for callers.
  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Callers trim before writing; a name with surrounding whitespace, an
  -- empty name or one over the limit is a bug upstream and fails loudly.
  constraint business_units_name_check
    check (name = btrim(name, E' \t\n\r') and char_length(name) between 1 and 120),

  -- is_active and deactivated_at move together (ADR 0009): an active row
  -- has no deactivation time, an inactive row has one.
  constraint business_units_deactivation_consistency_check
    check (is_active = (deactivated_at is null))
);

-- One name per tenant, ignoring letter case, and counting deactivated
-- units: two venues the owner cannot tell apart by name are a mistake,
-- even across legal entities, and a reactivated unit must not collide.
-- lower() follows the database locale, which handles Croatian letters.
create unique index business_units_tenant_name_unique
  on app.business_units (tenant_id, lower(name));

-- Composite-FK target on (id, legal_entity_id), mirroring
-- accounts_id_legal_entity_unique and its siblings in the financial
-- module. Lets tables in dependent modules enforce "same legal entity as
-- the business unit" with a composite foreign key.
create unique index business_units_id_legal_entity_unique
  on app.business_units (id, legal_entity_id);

-- tenant_id-leading composite indexes per CLAUDE.md.
create index business_units_tenant_legal_entity_idx
  on app.business_units (tenant_id, legal_entity_id);
create index business_units_tenant_active_idx
  on app.business_units (tenant_id, is_active);

-- RLS: standard tenant-isolation pattern. Two-argument current_setting
-- per ADR 0010 (an unset GUC yields NULL, so no rows, not an error).
alter table app.business_units enable row level security;

create policy tenant_isolation on app.business_units
  for all to app_user
  using (tenant_id = current_setting('app.current_tenant_id', true)::uuid)
  with check (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

grant select, insert, update on app.business_units to app_user, app_service;
-- No DELETE per ADR 0009: business units are deactivated, never deleted.
