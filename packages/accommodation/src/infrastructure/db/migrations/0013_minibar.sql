-- Accommodation, migration 0013: the minibar.
--
-- Rules: docs/modules/accommodation.md, "The minibar"; docs/adr/
-- 0025-accommodation-guest-bill.md, "The minibar, from the
-- housekeeper's phone (2026-12-23)".
--
-- What the minibar offers, and a record that someone looked. What was
-- used is an ordinary row of app.stay_charges, written in the same
-- transaction as the check.

-- ============================================================================
-- 1. app.minibar_items
-- ============================================================================

create table app.minibar_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  business_unit_id uuid not null,
  -- The business unit's legal entity, denormalized for the composite
  -- foreign keys below. Never supplied by a caller.
  legal_entity_id uuid not null,

  -- Paired with MINIBAR_ITEM_NAME_MAX_LENGTH in
  --   packages/accommodation/src/domain/minibar.ts
  -- It leaves room for "Minibar: ... × 99" in a charge's description,
  -- which holds 80 characters.
  name text not null
    constraint minibar_items_name_check
    check (name = btrim(name, E' \t\n\r') and char_length(name) between 1 and 60),

  -- For one piece, VAT included (Money, minor units). A charge is more
  -- than zero, so a price is too.
  price_amount bigint not null
    constraint minibar_items_price_check check (price_amount > 0),
  -- Mirrors @bi/core CURRENCY_EXPONENTS (ADR 0012): a currency added
  -- there is added here in a new migration.
  price_currency text not null
    constraint minibar_items_currency_check
    check (price_currency in ('EUR', 'USD', 'HRK', 'GBP', 'CHF')),

  -- The item's own tax class. Empty: the minibar's of the bill settings.
  tax_class_id uuid,

  sort_order integer not null default 0
    constraint minibar_items_sort_order_check check (sort_order >= 0),

  is_active boolean not null default true,
  deactivated_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint minibar_items_deactivation_consistency_check
    check (is_active = (deactivated_at is null)),
  constraint minibar_items_business_unit_in_legal_entity_fk
    foreign key (business_unit_id, legal_entity_id)
    references app.business_units(id, legal_entity_id),
  constraint minibar_items_tax_class_in_legal_entity_fk
    foreign key (tax_class_id, legal_entity_id)
    references app.tax_classes(id, legal_entity_id)
);

create unique index minibar_items_unit_name_unique
  on app.minibar_items (tenant_id, business_unit_id, lower(name));

alter table app.minibar_items enable row level security;

create policy tenant_isolation on app.minibar_items
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- No delete (ADR 0009).
grant select, insert, update on app.minibar_items to app_user, app_service;

-- ============================================================================
-- 2. app.minibar_checks
-- ============================================================================
--
-- Insert-only, so no `is_active` and no `updated_at`.

create table app.minibar_checks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  business_unit_id uuid not null,
  room_id uuid not null,
  -- The stay it was charged to.
  reservation_id uuid not null,

  -- How many pieces were used. Zero: someone looked and nothing was.
  pieces integer not null
    constraint minibar_checks_pieces_check check (pieces >= 0),

  checked_at timestamptz not null,
  -- The signed-in user. No FK, as on room_reservations.created_by.
  checked_by uuid not null,
  client_request_id uuid not null,
  created_at timestamptz not null default now(),

  constraint minibar_checks_room_in_business_unit_fk
    foreign key (room_id, business_unit_id)
    references app.rooms(id, business_unit_id),
  constraint minibar_checks_reservation_in_business_unit_fk
    foreign key (reservation_id, business_unit_id)
    references app.room_reservations(id, business_unit_id)
);

-- A request is written once. The charges hang on this too: they are in
-- the same transaction.
create unique index minibar_checks_client_request_unique
  on app.minibar_checks (tenant_id, business_unit_id, client_request_id);

create index minibar_checks_tenant_reservation_idx
  on app.minibar_checks (tenant_id, reservation_id, checked_at desc);

alter table app.minibar_checks enable row level security;

create policy tenant_isolation on app.minibar_checks
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert on app.minibar_checks to app_user, app_service;
