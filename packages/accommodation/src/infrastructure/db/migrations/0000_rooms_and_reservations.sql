-- Domain entities of the accommodation module: app.room_types,
-- app.rooms, app.room_rate_plans and app.room_reservations.
--
-- The rooms a venue lets, and the reservations that hold them. See
-- docs/modules/accommodation.md for the prose model and
-- docs/adr/0024-accommodation-reservations.md for the decisions.
--
-- First migration of the module, recorded in its own journal table,
-- app.__drizzle_migrations_accommodation. It runs after the migrations
-- of `org`, which `accommodation` declares as a dependency (ADR 0018),
-- and it references org's table app.business_units. Foreign keys in
-- that direction are allowed; org may not reference these tables.
--
-- The exclusion constraint on app.room_reservations needs the
-- btree_gist extension, which scripts/bootstrap-extensions.sql installs
-- (it also backs app.periods).

-- ============================================================================
-- app.room_types
-- ============================================================================

create table app.room_types (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Immutable after creation at the application layer. Plain FK: it
  -- guarantees existence, not same-tenant (FK checks do not go through
  -- RLS). The services look the business unit up under RLS first.
  business_unit_id uuid not null
    constraint room_types_business_unit_fk
    references app.business_units(id),

  -- "Standard Double". Stored trimmed. The length limit is paired with
  -- ROOM_TYPE_NAME_MAX_LENGTH in
  --   packages/accommodation/src/domain/room-type.ts
  -- Changing it (per ADR 0012) means updating that constant and a new
  -- migration that drops and recreates room_types_name_check.
  name text not null,

  -- How many people it sleeps. The range is paired with
  -- ROOM_TYPE_CAPACITY_MAX in the same file.
  capacity integer not null,

  -- The price of one night for the room, VAT included, as integer minor
  -- units plus currency (Money). Zero is allowed; negative is not.
  rate_amount bigint not null,

  -- The currency CHECK is paired with CURRENCY_EXPONENTS in
  --   packages/core/src/values/currency.ts
  -- and mirrors the CHECKs in the other modules. Adding a currency
  -- recreates all of them (ADR 0012).
  rate_currency text not null
    constraint room_types_rate_currency_check
    check (rate_currency in ('EUR', 'USD', 'HRK', 'GBP', 'CHF')),

  -- Lower comes first on screens.
  sort_order integer not null default 0,

  is_active boolean not null default true,
  deactivated_at timestamptz,

  -- Hosts lifecycle_history (ADR 0013); otherwise free for callers.
  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint room_types_name_check
    check (name = btrim(name, E' \t\n\r') and char_length(name) between 1 and 80),

  constraint room_types_capacity_check
    check (capacity between 1 and 20),

  constraint room_types_rate_not_negative_check
    check (rate_amount >= 0),

  constraint room_types_sort_order_check
    check (sort_order >= 0),

  -- is_active and deactivated_at move together (ADR 0009).
  constraint room_types_deactivation_consistency_check
    check (is_active = (deactivated_at is null))
);

-- One name per business unit, ignoring letter case, and counting
-- deactivated types. tenant_id leads per CLAUDE.md; this index also
-- serves "the room types of this business unit".
create unique index room_types_unit_name_unique
  on app.room_types (tenant_id, business_unit_id, lower(name));

-- Composite-FK target: lets a room and a reservation require that their
-- type belongs to their business unit.
create unique index room_types_id_business_unit_unique
  on app.room_types (id, business_unit_id);

alter table app.room_types enable row level security;

create policy tenant_isolation on app.room_types
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.room_types to app_user, app_service;
-- No DELETE per ADR 0009: room types are deactivated, never deleted.

-- ============================================================================
-- app.rooms
-- ============================================================================

create table app.rooms (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Immutable after creation at the application layer.
  business_unit_id uuid not null
    constraint rooms_business_unit_fk
    references app.business_units(id),

  -- Immutable after creation at the application layer: a reservation is
  -- for a type and holds a room of it (room_reservations_room_of_type_fk),
  -- so a room that changed its type would break the reservations that
  -- hold it.
  room_type_id uuid not null,

  -- What is on the door: "101", "12A". Stored trimmed. The length limit
  -- is paired with ROOM_NUMBER_MAX_LENGTH in
  --   packages/accommodation/src/domain/room.ts
  number text not null,

  -- The range is paired with ROOM_FLOOR_MIN and ROOM_FLOOR_MAX in the
  -- same file.
  floor integer not null,

  is_active boolean not null default true,
  deactivated_at timestamptz,

  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint rooms_number_check
    check (number = btrim(number, E' \t\n\r') and char_length(number) between 1 and 10),

  constraint rooms_floor_check
    check (floor between -5 and 200),

  constraint rooms_deactivation_consistency_check
    check (is_active = (deactivated_at is null)),

  -- A room's type is a type of the same business unit.
  constraint rooms_type_in_business_unit_fk
    foreign key (room_type_id, business_unit_id)
    references app.room_types(id, business_unit_id)
);

-- One number per business unit, ignoring letter case, and counting
-- deactivated rooms, so that "room 101" means one room in the venue's
-- history.
create unique index rooms_unit_number_unique
  on app.rooms (tenant_id, business_unit_id, lower(number));

-- Composite-FK target: lets a reservation require that the room it
-- holds is of the type it asked for.
create unique index rooms_id_room_type_unique
  on app.rooms (id, room_type_id);

-- "The rooms of this type".
create index rooms_tenant_room_type_idx
  on app.rooms (tenant_id, room_type_id);

alter table app.rooms enable row level security;

create policy tenant_isolation on app.rooms
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.rooms to app_user, app_service;
-- No DELETE per ADR 0009.

-- ============================================================================
-- app.room_rate_plans
-- ============================================================================

create table app.room_rate_plans (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Immutable after creation at the application layer.
  business_unit_id uuid not null
    constraint room_rate_plans_business_unit_fk
    references app.business_units(id),

  -- "With breakfast". Stored trimmed. The length limit is paired with
  -- RATE_PLAN_NAME_MAX_LENGTH in
  --   packages/accommodation/src/domain/rate-plan.ts
  name text not null,

  -- What the guest gets for it, in words. The length limit is paired
  -- with RATE_PLAN_INCLUDES_MAX_LENGTH in the same file.
  includes text,

  -- How much a night differs from the room type's price, in basis
  -- points of it, up or down: 1500 is 15 % more, -1000 is 10 % less.
  -- The range is paired with RATE_PLAN_ADJUSTMENT_BP_MIN and
  -- RATE_PLAN_ADJUSTMENT_BP_MAX in the same file. It is not a tax rate
  -- and so not a BasisPoints of @bi/core, which cannot be negative.
  adjustment_bp integer not null default 0,

  sort_order integer not null default 0,

  is_active boolean not null default true,
  deactivated_at timestamptz,

  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint room_rate_plans_name_check
    check (name = btrim(name, E' \t\n\r') and char_length(name) between 1 and 80),

  constraint room_rate_plans_includes_check
    check (
      includes is null
      or (includes = btrim(includes, E' \t\n\r') and char_length(includes) between 1 and 200)
    ),

  constraint room_rate_plans_adjustment_check
    check (adjustment_bp between -9000 and 30000),

  constraint room_rate_plans_sort_order_check
    check (sort_order >= 0),

  constraint room_rate_plans_deactivation_consistency_check
    check (is_active = (deactivated_at is null))
);

create unique index room_rate_plans_unit_name_unique
  on app.room_rate_plans (tenant_id, business_unit_id, lower(name));

-- Composite-FK target: lets a reservation require that its rate plan
-- belongs to its business unit.
create unique index room_rate_plans_id_business_unit_unique
  on app.room_rate_plans (id, business_unit_id);

alter table app.room_rate_plans enable row level security;

create policy tenant_isolation on app.room_rate_plans
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.room_rate_plans to app_user, app_service;
-- No DELETE per ADR 0009.

-- ============================================================================
-- app.room_reservations
-- ============================================================================
--
-- A room held for a guest for some nights. No is_active and no
-- deactivated_at: a reservation has a status instead, like a Period
-- (ADR 0015). It is never deleted.

create table app.room_reservations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  business_unit_id uuid not null
    constraint room_reservations_business_unit_fk
    references app.business_units(id),

  -- A running number per business unit, from 1, taken under the
  -- venue's booking lock. Shown as the reservation's code.
  number integer not null
    constraint room_reservations_number_check
    check (number >= 1),

  -- The guest: a name and, if given, a way to reach them. Personal
  -- data; never logged. The length limits are paired with the
  -- RESERVATION_*_MAX_LENGTH constants in
  --   packages/accommodation/src/domain/reservation.ts
  guest_name text not null,
  guest_email text,
  guest_phone text,

  adults integer not null,
  children integer not null default 0,

  -- The type asked for, and the room held. The room is always set, also
  -- once the reservation no longer holds it: it then says which room
  -- was held.
  room_type_id uuid not null,
  room_id uuid not null,

  -- Calendar dates of the venue. The nights are from `arrival` up to,
  -- not including, `departure`.
  arrival date not null,
  departure date not null,

  rate_plan_id uuid not null,

  -- The price per night for the room, VAT included, as worked out when
  -- the reservation was made (Money). A later change of the room type's
  -- price or of the rate plan does not touch it.
  rate_amount bigint not null,
  rate_currency text not null
    constraint room_reservations_rate_currency_check
    check (rate_currency in ('EUR', 'USD', 'HRK', 'GBP', 'CHF')),

  -- Where it came from, as a label. Nothing is connected.
  channel text not null,

  -- What the guest asked for, in words.
  requests text,

  -- `booked` and `confirmed` hold the room; `cancelled` and `no-show`
  -- do not, and are final. The values are the frontend's own strings.
  -- The CHECK is paired with RESERVATION_STATUSES in
  --   packages/accommodation/src/domain/reservation.ts
  -- Adding a status (per ADR 0012) means updating that constant, the
  -- list of statuses that hold a room in the exclusion constraint
  -- below if the new one holds it, and this CHECK, in a new migration.
  status text not null default 'booked'
    constraint room_reservations_status_check
    check (status in ('booked', 'confirmed', 'cancelled', 'no-show')),

  -- The id the client gave the request that made it, so that the same
  -- request sent again holds no second room.
  client_request_id uuid not null,

  -- The signed-in user who made it. No FK: it is a user of Supabase
  -- Auth or SYSTEM_ACTOR_ID, as on app.periods.
  created_by uuid not null,

  -- Hosts status_history: every status it had, when, set by whom, with
  -- a note if one was given.
  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint room_reservations_guest_name_check
    check (guest_name = btrim(guest_name, E' \t\n\r') and char_length(guest_name) between 1 and 120),

  constraint room_reservations_guest_contact_check
    check (
      (guest_email is null
        or (guest_email = btrim(guest_email, E' \t\n\r') and char_length(guest_email) between 3 and 254))
      and
      (guest_phone is null
        or (guest_phone = btrim(guest_phone, E' \t\n\r') and char_length(guest_phone) between 3 and 40))
    ),

  constraint room_reservations_guests_check
    check (adults between 1 and 20 and children between 0 and 20),

  -- At least one night, at most a year of them.
  constraint room_reservations_dates_check
    check (departure > arrival and departure - arrival <= 365),

  constraint room_reservations_rate_not_negative_check
    check (rate_amount >= 0),

  constraint room_reservations_channel_check
    check (channel = btrim(channel, E' \t\n\r') and char_length(channel) between 1 and 40),

  constraint room_reservations_requests_check
    check (
      requests is null
      or (requests = btrim(requests, E' \t\n\r') and char_length(requests) between 1 and 500)
    ),

  -- The type asked for is a type of the reservation's business unit.
  constraint room_reservations_type_in_business_unit_fk
    foreign key (room_type_id, business_unit_id)
    references app.room_types(id, business_unit_id),

  -- The room held is of the type asked for. With the constraint above
  -- and rooms_type_in_business_unit_fk it is also a room of the
  -- reservation's business unit.
  constraint room_reservations_room_of_type_fk
    foreign key (room_id, room_type_id)
    references app.rooms(id, room_type_id),

  constraint room_reservations_rate_plan_in_business_unit_fk
    foreign key (rate_plan_id, business_unit_id)
    references app.room_rate_plans(id, business_unit_id),

  -- No room is held twice for one night (ADR 0024, decision 4). Among
  -- reservations that hold their room, no two of the same room have a
  -- night in common. `[)`: the night of departure is free for the next
  -- guest. The services take the venue's booking lock before they look
  -- for a free room and write; this stands behind them.
  constraint room_reservations_no_double_hold
    exclude using gist (
      room_id with =,
      daterange(arrival, departure, '[)') with &&
    )
    where (status in ('booked', 'confirmed'))
);

create unique index room_reservations_unit_number_unique
  on app.room_reservations (tenant_id, business_unit_id, number);

-- A request is written once.
create unique index room_reservations_unit_request_unique
  on app.room_reservations (tenant_id, business_unit_id, client_request_id);

-- "The reservations of this venue that touch these dates", by arrival.
create index room_reservations_tenant_unit_arrival_idx
  on app.room_reservations (tenant_id, business_unit_id, arrival);

alter table app.room_reservations enable row level security;

create policy tenant_isolation on app.room_reservations
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- A reservation is inserted when it is made. After that its status,
-- the room it holds and its history may be written, and nothing else:
-- the guest, the dates and the price are as they were agreed. (Changing
-- them is a later slice, and will widen this grant in its migration.)
-- No DELETE.
grant select, insert on app.room_reservations to app_user, app_service;
grant update (status, room_id, metadata, updated_at)
  on app.room_reservations to app_user, app_service;
