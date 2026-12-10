-- The guest's bill, first step: what a stay owes. See
-- docs/modules/accommodation.md, "The guest's bill", and ADR 0025.
--
-- Nothing here is an invoice. No number, no fiscal record, no ledger
-- entry and no payment: when a guest pays, the till issues the invoice
-- (ADR 0025, decision 1), in a later step.
--
-- A bill has no table of its own. It is worked out from the
-- reservation, the venue's settings and the charges below each time it
-- is read. Three tables hold what that needs:
--
--   app.accommodation_bill_settings   the tourist tax and the tax class
--                                     of each department, per venue
--   app.stay_charges                  what a person added to a stay's
--                                     bill, and what took it off again
--   app.stay_bill_lines               which lines of a stay were moved
--                                     to its second bill
--
-- Foreign keys point to app.business_units (org) and app.tax_classes
-- (financial), modules that accommodation declares as dependencies.
-- All three tables are tenant-scoped with the standard RLS policy.

-- Composite-FK target: lets a charge and a moved line require that
-- their reservation is of their business unit.
create unique index room_reservations_id_business_unit_unique
  on app.room_reservations (id, business_unit_id);

-- ============================================================================
-- app.accommodation_bill_settings
-- ============================================================================
--
-- One row per business unit, keyed by it and written whole, like
-- app.till_settings. No generated id and no is_active: there is one
-- row per venue, it is replaced, and a venue without it has no bill to
-- show.

create table app.accommodation_bill_settings (
  business_unit_id uuid primary key,
  tenant_id uuid not null references app.tenants(id),

  -- The business unit's legal entity, denormalized for the composite
  -- foreign keys below. Never supplied by a caller.
  legal_entity_id uuid not null,

  -- The tax class of a room night.
  room_tax_class_id uuid not null,

  -- The tax class of each department a charge can be added under. A
  -- department without one cannot be charged. The departments are
  -- paired with CHARGE_DEPARTMENTS in
  --   packages/accommodation/src/infrastructure/db/tables/stay-charges.ts
  -- Adding one means a column here, a value in the CHECK on
  -- app.stay_charges, and that constant, in a new migration.
  minibar_tax_class_id uuid,
  restaurant_tax_class_id uuid,
  bar_tax_class_id uuid,
  laundry_tax_class_id uuid,
  other_tax_class_id uuid,

  -- The tourist tax per person per night (Money, minor units): for
  -- nights from 1 April to 30 September, and for the rest of the year
  -- (Pravilnik NN 71/19 sets bounds for exactly these two periods; the
  -- county sets the amounts). Zero means it is not charged.
  tourist_tax_summer_amount bigint not null,
  tourist_tax_winter_amount bigint not null,

  -- Mirrors @bi/core CURRENCY_EXPONENTS (ADR 0012): a currency added
  -- there is added here in a new migration.
  currency text not null
    constraint accommodation_bill_settings_currency_check
    check (currency in ('EUR', 'USD', 'HRK', 'GBP', 'CHF')),

  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint accommodation_bill_settings_tourist_tax_check
    check (tourist_tax_summer_amount >= 0 and tourist_tax_winter_amount >= 0),

  -- "The unit exists" and "legal_entity_id is its legal entity" in one.
  constraint accommodation_bill_settings_unit_in_legal_entity_fk
    foreign key (business_unit_id, legal_entity_id)
    references app.business_units(id, legal_entity_id),

  -- A venue bills under its own company's tax classes.
  constraint accommodation_bill_settings_room_tax_class_fk
    foreign key (room_tax_class_id, legal_entity_id)
    references app.tax_classes(id, legal_entity_id),
  constraint accommodation_bill_settings_minibar_tax_class_fk
    foreign key (minibar_tax_class_id, legal_entity_id)
    references app.tax_classes(id, legal_entity_id),
  constraint accommodation_bill_settings_restaurant_tax_class_fk
    foreign key (restaurant_tax_class_id, legal_entity_id)
    references app.tax_classes(id, legal_entity_id),
  constraint accommodation_bill_settings_bar_tax_class_fk
    foreign key (bar_tax_class_id, legal_entity_id)
    references app.tax_classes(id, legal_entity_id),
  constraint accommodation_bill_settings_laundry_tax_class_fk
    foreign key (laundry_tax_class_id, legal_entity_id)
    references app.tax_classes(id, legal_entity_id),
  constraint accommodation_bill_settings_other_tax_class_fk
    foreign key (other_tax_class_id, legal_entity_id)
    references app.tax_classes(id, legal_entity_id)
);

create index accommodation_bill_settings_tenant_idx
  on app.accommodation_bill_settings (tenant_id);

alter table app.accommodation_bill_settings enable row level security;

create policy tenant_isolation on app.accommodation_bill_settings
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.accommodation_bill_settings to app_user, app_service;
-- No DELETE per ADR 0009.

-- ============================================================================
-- app.stay_charges
-- ============================================================================
--
-- Written once and never again. A wrong charge is taken off by another
-- row, with the amount negated and a reason: no UPDATE, no DELETE.

create table app.stay_charges (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  business_unit_id uuid not null,
  reservation_id uuid not null,

  -- Paired with CHARGE_DEPARTMENTS (see above). A room night and the
  -- tourist tax are not here: they are worked out, never stored.
  department text not null
    constraint stay_charges_department_check
    check (department in ('minibar', 'restaurant', 'bar', 'laundry', 'other')),

  -- What it was. A removal carries the description of the charge it
  -- takes off. The limits are paired with STAY_CHARGE_DESCRIPTION_MIN
  -- and _MAX_LENGTH in
  --   packages/accommodation/src/domain/stay-charge.ts
  description text not null,

  -- The department's tax class at this venue when the charge was added.
  -- Its rates are read when the bill is; what is fixed here is which
  -- class, so that a later change of the settings moves no charge that
  -- is already on a bill. That it is a class of the venue's own legal
  -- entity is the settings' foreign key at the moment it was copied.
  tax_class_id uuid not null
    constraint stay_charges_tax_class_fk
    references app.tax_classes(id),

  -- VAT included (Money, minor units). More than zero for a charge;
  -- for a removal the charge's amount negated.
  amount bigint not null,
  currency text not null
    constraint stay_charges_currency_check
    check (currency in ('EUR', 'USD', 'HRK', 'GBP', 'CHF')),

  -- The venue's own calendar date when it was added.
  charged_on date not null,

  -- Set together on a removal: the charge it takes off, and why. The
  -- reason's limit is paired with STAY_CHARGE_REASON_MAX_LENGTH.
  removes_charge_id uuid,
  reason text,

  -- The id the client gave the request that added a charge, so that the
  -- same request sent again adds no second one. A removal has none: a
  -- charge is taken off once, which the unique index below holds.
  client_request_id uuid,

  -- The signed-in user. No FK, as on room_reservations.created_by.
  created_by uuid not null,
  created_at timestamptz not null default now(),

  constraint stay_charges_description_check
    check (
      description = btrim(description, E' \t\n\r')
      and char_length(description) between 2 and 80
    ),

  -- A charge is positive and names its request; a removal is negative,
  -- names what it removes and says why.
  constraint stay_charges_kind_consistency_check
    check (
      (removes_charge_id is null and amount > 0 and reason is null
        and client_request_id is not null)
      or
      (removes_charge_id is not null and amount < 0 and client_request_id is null
        and reason is not null
        and reason = btrim(reason, E' \t\n\r')
        and char_length(reason) between 1 and 200)
    ),

  constraint stay_charges_reservation_in_business_unit_fk
    foreign key (reservation_id, business_unit_id)
    references app.room_reservations(id, business_unit_id)
);

-- Composite-FK target for the self-reference below.
create unique index stay_charges_id_reservation_unique
  on app.stay_charges (id, reservation_id);

-- A removal takes off a charge of the same stay.
alter table app.stay_charges
  add constraint stay_charges_removes_in_reservation_fk
  foreign key (removes_charge_id, reservation_id)
  references app.stay_charges(id, reservation_id);

-- A charge is taken off once.
create unique index stay_charges_removes_unique
  on app.stay_charges (removes_charge_id)
  where removes_charge_id is not null;

-- A request is written once.
create unique index stay_charges_unit_request_unique
  on app.stay_charges (tenant_id, business_unit_id, client_request_id)
  where client_request_id is not null;

-- "The charges of this stay", which is every read of a bill.
create index stay_charges_tenant_reservation_idx
  on app.stay_charges (tenant_id, reservation_id);

alter table app.stay_charges enable row level security;

create policy tenant_isolation on app.stay_charges
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert on app.stay_charges to app_user, app_service;

-- A removal is the opposite of a charge. Checked when the row is
-- inserted, because it is about another row and no CHECK can say it:
-- the row it removes is a charge and not itself a removal, and it has
-- the same department, description, tax class and currency and the
-- opposite amount. (That the two are of one stay is the foreign key above; that
-- a charge is removed once is the unique index.)
--
-- The form follows app.check_till_cash_movement (till migration 0003):
-- SECURITY INVOKER, an explicit search_path, error code 23000 with the
-- constraint name 'stay_charges_consistency_check'.

create function app.check_stay_charge() returns trigger
  language plpgsql
  security invoker
  set search_path = app, pg_catalog
as $$
declare
  v_removed app.stay_charges%rowtype;
begin
  if new.removes_charge_id is not null then
    select * into v_removed
    from app.stay_charges
    where id = new.removes_charge_id;

    if not found then
      raise exception 'Stay charge % removes a charge that cannot be read', new.id
        using errcode = '23000', constraint = 'stay_charges_consistency_check';
    end if;
    if v_removed.removes_charge_id is not null then
      raise exception 'Stay charge % removes %, which is itself a removal',
        new.id, v_removed.id
        using errcode = '23000', constraint = 'stay_charges_consistency_check';
    end if;
    if v_removed.department <> new.department
       or v_removed.description <> new.description
       or v_removed.tax_class_id <> new.tax_class_id
       or v_removed.currency <> new.currency
       or v_removed.amount <> -new.amount then
      raise exception 'Stay charge % is not the opposite of %, which it removes',
        new.id, v_removed.id
        using errcode = '23000', constraint = 'stay_charges_consistency_check';
    end if;
  end if;

  return new;
end;
$$;

create trigger stay_charges_consistency_check
  before insert on app.stay_charges
  for each row
  execute function app.check_stay_charge();

-- ============================================================================
-- app.stay_bill_lines
-- ============================================================================
--
-- A stay has one bill, or two when it is split. A line is on the first
-- unless it has a row here that says otherwise, so a stay that was
-- never split has no rows. A line is named by a key, because most
-- lines of a bill are worked out and have no row to point at:
--
--   night:2026-12-10         the room night of that date
--   tourist-tax:2026-12-10   the tourist tax of that night
--   charge:<uuid>            a charge of app.stay_charges
--
-- The format is paired with BILL_LINE_KEY_PATTERN in
--   packages/accommodation/src/domain/guest-bill.ts
--
-- No is_active and no generated id: a row is a fact about one line and
-- is changed in place when the line is moved back.

create table app.stay_bill_lines (
  tenant_id uuid not null references app.tenants(id),
  business_unit_id uuid not null,
  reservation_id uuid not null,

  line_key text not null
    constraint stay_bill_lines_key_check
    check (
      line_key ~ '^(night|tourist-tax):[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or line_key ~ '^charge:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    ),

  bill smallint not null
    constraint stay_bill_lines_bill_check
    check (bill in (1, 2)),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  primary key (reservation_id, line_key),

  constraint stay_bill_lines_reservation_in_business_unit_fk
    foreign key (reservation_id, business_unit_id)
    references app.room_reservations(id, business_unit_id)
);

create index stay_bill_lines_tenant_reservation_idx
  on app.stay_bill_lines (tenant_id, reservation_id);

alter table app.stay_bill_lines enable row level security;

create policy tenant_isolation on app.stay_bill_lines
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert on app.stay_bill_lines to app_user, app_service;
grant update (bill, updated_at) on app.stay_bill_lines to app_user, app_service;
-- No DELETE per ADR 0009.
