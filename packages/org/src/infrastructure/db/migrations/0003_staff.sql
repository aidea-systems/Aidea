-- Domain entities: app.staff_members and app.staff_business_units (org
-- module).
--
-- A staff member is a person who works at the owner's venues and
-- identifies themselves at a shared tablet with a PIN. They are not
-- login accounts. See docs/modules/org.md "StaffMember" for the prose
-- model and the decisions behind it.

-- ============================================================================
-- app.staff_members
-- ============================================================================

create table app.staff_members (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- The name picked from the list and printed on receipts. Stored
  -- trimmed. The length limit is paired with STAFF_NAME_MAX_LENGTH in
  --   packages/org/src/domain/staff-member.ts
  -- Changing it (per ADR 0012) means updating that constant and a new
  -- migration that drops and recreates staff_members_name_check.
  name text not null,

  -- Optional for now; needed to issue a fiscal receipt, a requirement
  -- added with the till. Validated by parseOib at the application
  -- layer; the CHECK is the same length rule legal_entities.oib has.
  oib text,

  -- The PIN, hashed with scrypt and a per-row random salt, in the form
  -- written by hashPin in
  --   packages/org/src/domain/pin.ts
  -- The PIN itself is never stored. NOT NULL: every staff member has a
  -- PIN from the moment they exist.
  pin_hash text not null,

  -- Wrong PINs in a row since the last correct one or the last lockout.
  -- The limit (5) and the lockout length (5 minutes) are application
  -- constants in the same file as the hashing; the database only keeps
  -- the count and the time.
  failed_pin_attempts integer not null default 0,
  pin_locked_until timestamptz,

  is_active boolean not null default true,
  deactivated_at timestamptz,

  -- Hosts lifecycle_history (ADR 0013); otherwise free for callers.
  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint staff_members_name_check
    check (name = btrim(name, E' \t\n\r') and char_length(name) between 1 and 120),

  constraint staff_members_oib_length_check
    check (oib is null or length(oib) = 11),

  constraint staff_members_failed_pin_attempts_check
    check (failed_pin_attempts >= 0),

  -- is_active and deactivated_at move together (ADR 0009).
  constraint staff_members_deactivation_consistency_check
    check (is_active = (deactivated_at is null))
);

-- One name per tenant, ignoring letter case, and counting deactivated
-- staff: the name is what a person picks and what a receipt shows.
create unique index staff_members_tenant_name_unique
  on app.staff_members (tenant_id, lower(name));

-- One row per person: an OIB appears at most once per tenant, counting
-- deactivated staff. Partial, because the OIB is optional.
create unique index staff_members_tenant_oib_unique
  on app.staff_members (tenant_id, oib)
  where oib is not null;

alter table app.staff_members enable row level security;

create policy tenant_isolation on app.staff_members
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.staff_members to app_user, app_service;
-- No DELETE per ADR 0009: staff are deactivated, never deleted.

-- ============================================================================
-- app.staff_business_units
-- ============================================================================
--
-- Which business units a staff member works at. One row per pair once
-- the pair has ever been assigned; un-assigning sets is_active to false
-- and keeps the row, so "who worked where" is not lost.

create table app.staff_business_units (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  staff_member_id uuid not null
    constraint staff_business_units_staff_member_fk
    references app.staff_members(id),

  -- Plain FKs: they guarantee existence, not same-tenant (FK checks do
  -- not go through RLS). The services look both rows up under RLS first.
  business_unit_id uuid not null
    constraint staff_business_units_business_unit_fk
    references app.business_units(id),

  is_active boolean not null default true,
  deactivated_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint staff_business_units_deactivation_consistency_check
    check (is_active = (deactivated_at is null))
);

-- At most one row per staff member and business unit. Also serves "the
-- units of this staff member".
create unique index staff_business_units_pair_unique
  on app.staff_business_units (tenant_id, staff_member_id, business_unit_id);

-- "The staff of this business unit", the tablet's pick list.
create index staff_business_units_tenant_unit_active_idx
  on app.staff_business_units (tenant_id, business_unit_id)
  where is_active;

alter table app.staff_business_units enable row level security;

create policy tenant_isolation on app.staff_business_units
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.staff_business_units to app_user, app_service;
-- No DELETE per ADR 0009.
