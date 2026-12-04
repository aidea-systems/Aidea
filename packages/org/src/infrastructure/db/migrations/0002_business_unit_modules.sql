-- Domain entity: app.business_unit_modules (org module).
--
-- One row per business unit and switchable module, recording whether the
-- module is on for that unit (ADR 0018). See "Module switch" in
-- docs/modules/org.md for the prose model.
--
-- Carve-out from ADR 0009's column set: there is no is_active /
-- deactivated_at. is_enabled is the row's whole lifecycle; a second flag
-- meaning "this switch row is retired" would have no business meaning.
-- Same reasoning as Period's status column (ADR 0015). The no-delete rule
-- itself still applies: no DELETE is granted.

create table app.business_unit_modules (
  -- Internal. A switch is addressed by (business_unit_id, module_key).
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Plain single-column FK: guarantees the unit exists, not that it is
  -- in the same tenant (FK checks do not go through RLS). The services
  -- load and lock the business unit under RLS before writing a switch,
  -- which is what enforces same-tenant.
  business_unit_id uuid not null
    constraint business_unit_modules_business_unit_fk
    references app.business_units(id),

  -- The module's key from the module registry, e.g. 'till'. Which keys
  -- exist is decided by code (the registry in apps/api/src/modules.ts),
  -- so this is an open-text column: the database checks the shape only,
  -- and the services check the key against the registry. The pattern is
  -- paired with MODULE_KEY_PATTERN in
  --   packages/core/src/runtime/module-registry.ts
  -- Changing the allowed shape (per ADR 0012) means updating that
  -- constant and a new migration that drops and recreates this CHECK.
  module_key text not null
    constraint business_unit_modules_module_key_format_check
    check (module_key ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),

  -- A missing row means off. No default: every writer states the value.
  is_enabled boolean not null,

  -- Hosts switch_history: one entry per change, with event, reason,
  -- acting user and time.
  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- At most one row per business unit and module. Also the lookup path for
-- "is this module on for this unit", which the API guard runs on every
-- request to a switchable module.
create unique index business_unit_modules_unit_module_unique
  on app.business_unit_modules (business_unit_id, module_key);

-- tenant_id-leading composite index per CLAUDE.md.
create index business_unit_modules_tenant_unit_idx
  on app.business_unit_modules (tenant_id, business_unit_id);

-- RLS: standard tenant-isolation pattern, in the nullif form required
-- since migration 0001 (see "Required RLS" in CLAUDE.md).
alter table app.business_unit_modules enable row level security;

create policy tenant_isolation on app.business_unit_modules
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.business_unit_modules to app_user, app_service;
-- No DELETE per ADR 0009: switching off keeps the row.
