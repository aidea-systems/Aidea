-- Domain entities of the table-service module: app.dining_areas,
-- app.dining_tables, app.tabs and app.tab_lines.
--
-- A venue's tables, and for each table that is being served what it has
-- ordered and not yet paid. See docs/modules/table-service.md for the
-- prose model and docs/adr/0023-table-service-tabs.md for the decisions.
--
-- First migration of the module, recorded in its own journal table,
-- app.__drizzle_migrations_table_service. It runs after the migrations
-- of `org`, `catalog` and `till`, which `table-service` declares as
-- dependencies (ADR 0018), and it references their tables:
-- app.business_units and app.staff_members (org), app.articles
-- (catalog), app.receipts (till). Foreign keys in that direction are
-- allowed; none of those modules may reference these tables.

-- ============================================================================
-- app.dining_areas
-- ============================================================================

create table app.dining_areas (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Immutable after creation at the application layer. Plain FK: it
  -- guarantees existence, not same-tenant (FK checks do not go through
  -- RLS). The services look the business unit up under RLS first.
  business_unit_id uuid not null
    constraint dining_areas_business_unit_fk
    references app.business_units(id),

  -- Display name: "Unutra", "Terasa". Stored trimmed. The length limit
  -- is paired with DINING_AREA_NAME_MAX_LENGTH in
  --   packages/table-service/src/domain/dining-area.ts
  -- Changing it (per ADR 0012) means updating that constant and a new
  -- migration that drops and recreates dining_areas_name_check.
  name text not null,

  -- Lower comes first on screens.
  sort_order integer not null default 0,

  is_active boolean not null default true,
  deactivated_at timestamptz,

  -- Hosts lifecycle_history (ADR 0013); otherwise free for callers.
  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint dining_areas_name_check
    check (name = btrim(name, E' \t\n\r') and char_length(name) between 1 and 60),

  constraint dining_areas_sort_order_check
    check (sort_order >= 0),

  -- is_active and deactivated_at move together (ADR 0009).
  constraint dining_areas_deactivation_consistency_check
    check (is_active = (deactivated_at is null))
);

-- One name per business unit, ignoring letter case, and counting
-- deactivated areas. tenant_id leads per CLAUDE.md; this index also
-- serves "the areas of this business unit".
create unique index dining_areas_unit_name_unique
  on app.dining_areas (tenant_id, business_unit_id, lower(name));

-- Composite-FK target: lets a table require that its area belongs to
-- the table's business unit.
create unique index dining_areas_id_business_unit_unique
  on app.dining_areas (id, business_unit_id);

alter table app.dining_areas enable row level security;

create policy tenant_isolation on app.dining_areas
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.dining_areas to app_user, app_service;
-- No DELETE per ADR 0009: areas are deactivated, never deleted.

-- ============================================================================
-- app.dining_tables
-- ============================================================================

create table app.dining_tables (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Immutable after creation at the application layer.
  business_unit_id uuid not null
    constraint dining_tables_business_unit_fk
    references app.business_units(id),

  -- The area the table stands in. It can be changed.
  dining_area_id uuid not null,

  -- What the staff call the table: "5", "T2". Stored trimmed. The
  -- length limit is paired with DINING_TABLE_LABEL_MAX_LENGTH in
  --   packages/table-service/src/domain/dining-table.ts
  label text not null,

  -- How many people it seats. The range is paired with
  -- DINING_TABLE_SEATS_MAX in the same file.
  seats integer not null,

  -- Lower comes first within its area.
  sort_order integer not null default 0,

  is_active boolean not null default true,
  deactivated_at timestamptz,

  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint dining_tables_label_check
    check (label = btrim(label, E' \t\n\r') and char_length(label) between 1 and 20),

  constraint dining_tables_seats_check
    check (seats between 1 and 99),

  constraint dining_tables_sort_order_check
    check (sort_order >= 0),

  constraint dining_tables_deactivation_consistency_check
    check (is_active = (deactivated_at is null)),

  -- A table's area is an area of the same business unit.
  constraint dining_tables_area_in_business_unit_fk
    foreign key (dining_area_id, business_unit_id)
    references app.dining_areas(id, business_unit_id)
);

-- One label per business unit, ignoring letter case, and counting
-- deactivated tables, so that "table 5" means one table in the venue's
-- history.
create unique index dining_tables_unit_label_unique
  on app.dining_tables (tenant_id, business_unit_id, lower(label));

-- Composite-FK target: lets a tab require that its table belongs to the
-- tab's business unit.
create unique index dining_tables_id_business_unit_unique
  on app.dining_tables (id, business_unit_id);

-- "The tables of this area".
create index dining_tables_tenant_area_idx
  on app.dining_tables (tenant_id, dining_area_id);

alter table app.dining_tables enable row level security;

create policy tenant_isolation on app.dining_tables
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.dining_tables to app_user, app_service;
-- No DELETE per ADR 0009.

-- ============================================================================
-- app.tabs
-- ============================================================================
--
-- What one table has ordered and not yet paid. A tab is not a document
-- of sale: it has no number, is not fiscalized and posts nothing. The
-- receipt that pays it is the till's.
--
-- No is_active and no deactivated_at: a tab has a status instead, like a
-- Period (ADR 0015). It is never deleted.

create table app.tabs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  business_unit_id uuid not null,
  dining_table_id uuid not null,

  -- `open` while the table is being served; `paid` once its receipt
  -- exists; `emptied` when everything on it was taken off. The last two
  -- are final. The CHECK is paired with TAB_STATUSES in
  --   packages/table-service/src/domain/tab.ts
  -- Adding a status (per ADR 0012) means updating that constant, the
  -- two consistency CHECKs below and this CHECK, in a new migration.
  status text not null default 'open'
    constraint tabs_status_check
    check (status in ('open', 'paid', 'emptied')),

  -- Rises by one with every request that adds lines to the tab. Whoever
  -- takes payment says which version they saw (ADR 0023, decision 7).
  version integer not null default 0
    constraint tabs_version_check
    check (version >= 0),

  -- When the first thing was put on it, and by whom. The name is copied:
  -- it is what a screen shows, and a staff member can be renamed.
  opened_at timestamptz not null,
  opened_by_staff_member_id uuid not null
    constraint tabs_opened_by_staff_member_fk
    references app.staff_members(id),
  opened_by_name text not null,

  -- When it was paid or emptied, and by whom.
  closed_at timestamptz,
  closed_by_staff_member_id uuid
    constraint tabs_closed_by_staff_member_fk
    references app.staff_members(id),
  closed_by_name text,

  -- The receipt it was paid with (till). Plain FK: existence only. That
  -- the receipt is of this business unit is the service's doing, which
  -- has the till issue it in the same transaction.
  receipt_id uuid
    constraint tabs_receipt_fk
    references app.receipts(id),

  -- The id the client gave the payment request, so that the same
  -- request sent again is answered with the same receipt.
  payment_client_request_id uuid,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- A tab is of the same business unit as its table.
  constraint tabs_table_in_business_unit_fk
    foreign key (dining_table_id, business_unit_id)
    references app.dining_tables(id, business_unit_id),

  -- An open tab has no closing; a closed one has all three parts of it.
  constraint tabs_closed_consistency_check
    check (
      (status = 'open'
        and closed_at is null
        and closed_by_staff_member_id is null
        and closed_by_name is null)
      or
      (status <> 'open'
        and closed_at is not null
        and closed_by_staff_member_id is not null
        and closed_by_name is not null)
    ),

  -- A tab is paid exactly when its receipt exists.
  constraint tabs_paid_consistency_check
    check (
      (status = 'paid') = (receipt_id is not null)
      and (status = 'paid') = (payment_client_request_id is not null)
    )
);

-- One open tab per table. The services hold the table's row locked
-- while they look and write; this stands behind them.
create unique index tabs_one_open_per_table
  on app.tabs (tenant_id, dining_table_id)
  where status = 'open';

-- A receipt pays at most one tab.
create unique index tabs_receipt_unique
  on app.tabs (tenant_id, receipt_id)
  where receipt_id is not null;

-- Composite-FK target: lets a tab line require that it is of its tab's
-- business unit.
create unique index tabs_id_business_unit_unique
  on app.tabs (id, business_unit_id);

-- "The open tabs of this venue", which the floor reads.
create index tabs_tenant_unit_status_idx
  on app.tabs (tenant_id, business_unit_id, status);

alter table app.tabs enable row level security;

create policy tenant_isolation on app.tabs
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- A tab is inserted when the first thing is put on a table. After that
-- only its version and the columns that closing sets may be written, so
-- the table it belongs to and who opened it cannot be rewritten.
-- No DELETE.
grant select, insert on app.tabs to app_user, app_service;
grant update (
  status,
  version,
  closed_at,
  closed_by_staff_member_id,
  closed_by_name,
  receipt_id,
  payment_client_request_id,
  updated_at
) on app.tabs to app_user, app_service;

-- A closed tab does not change.
--
-- The grant above lets the closing columns be written; this makes sure
-- they are written once. A paid tab cannot be pointed at another
-- receipt and an emptied one cannot be reopened, by the application or
-- by anyone else going through SQL.
--
-- A plain BEFORE UPDATE row trigger: the answer depends on no other
-- row. SECURITY INVOKER and a pinned search_path, as in the other
-- trigger functions (see packages/financial, migration 0015).

create or replace function app.refuse_change_to_closed_tab() returns trigger
  language plpgsql
  security invoker
  set search_path = app, pg_catalog
as $$
begin
  if old.status <> 'open' then
    raise exception 'Tab % is % and cannot be changed', old.id, old.status
      using errcode = '23000', constraint = 'tabs_closed_immutable';
  end if;
  return new;
end;
$$;

create trigger tabs_closed_immutable
  before update on app.tabs
  for each row
  execute function app.refuse_change_to_closed_tab();

-- ============================================================================
-- app.tab_lines
-- ============================================================================
--
-- One thing put on a tab, or one thing taken off it. Lines are only
-- ever inserted: until a table pays nothing fiscal exists, so the tab
-- is where a sale could be made to disappear (ADR 0023, decision 5).
-- Taking something off is a line of its own, which names the order line
-- it takes from, who did it and why.

create table app.tab_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  business_unit_id uuid not null,
  tab_id uuid not null,

  -- Its place on the tab, counted from 1.
  line_number integer not null
    constraint tab_lines_line_number_check
    check (line_number >= 1),

  -- What (catalog). Plain FK: existence only. That the article is of
  -- this business unit is the service's check, through the catalog's
  -- lookup, which is scoped to the unit.
  article_id uuid not null
    constraint tab_lines_article_fk
    references app.articles(id),

  -- A whole number of pieces: positive on an order, negative on a
  -- removal. The range is paired with TAB_LINE_QUANTITY_MAX in
  --   packages/table-service/src/domain/tab.ts
  quantity integer not null
    constraint tab_lines_quantity_check
    check (quantity <> 0 and quantity between -999 and 999),

  -- On a removal: the order line it takes from, and why. The length
  -- limit is paired with TAB_REMOVAL_REASON_MAX_LENGTH in the same file.
  removes_line_id uuid,
  removal_reason text,

  -- When, and by whom. The name is copied.
  added_at timestamptz not null,
  added_by_staff_member_id uuid not null
    constraint tab_lines_added_by_staff_member_fk
    references app.staff_members(id),
  added_by_name text not null,

  -- The id the client gave the request that wrote this line, and the
  -- line's place in that request, counted from 1. Together they make a
  -- request safe to repeat.
  client_request_id uuid not null,
  request_position integer not null
    constraint tab_lines_request_position_check
    check (request_position >= 1),

  created_at timestamptz not null default now(),

  -- A line is of the same business unit as its tab.
  constraint tab_lines_tab_in_business_unit_fk
    foreign key (tab_id, business_unit_id)
    references app.tabs(id, business_unit_id),

  -- An order has no line it removes and no reason; a removal has both.
  constraint tab_lines_kind_consistency_check
    check (
      (removes_line_id is null and quantity > 0 and removal_reason is null)
      or
      (removes_line_id is not null
        and quantity < 0
        and removal_reason is not null
        and removal_reason = btrim(removal_reason, E' \t\n\r')
        and char_length(removal_reason) between 1 and 200)
    )
);

create unique index tab_lines_tab_line_number_unique
  on app.tab_lines (tab_id, line_number);

-- A request is written once.
create unique index tab_lines_unit_request_unique
  on app.tab_lines (tenant_id, business_unit_id, client_request_id, request_position);

-- Composite-FK target for the self-reference below.
create unique index tab_lines_id_tab_unique
  on app.tab_lines (id, tab_id);

-- A removal names a line of the same tab.
alter table app.tab_lines
  add constraint tab_lines_removes_line_in_tab_fk
  foreign key (removes_line_id, tab_id)
  references app.tab_lines(id, tab_id);

-- "The lines of this tab", tenant first.
create index tab_lines_tenant_tab_idx
  on app.tab_lines (tenant_id, tab_id);

-- "What has been taken from this line".
create index tab_lines_tenant_removes_line_idx
  on app.tab_lines (tenant_id, removes_line_id)
  where removes_line_id is not null;

alter table app.tab_lines enable row level security;

create policy tenant_isolation on app.tab_lines
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- Insert only. No UPDATE and no DELETE, for anyone going through the
-- application's roles.
grant select, insert on app.tab_lines to app_user, app_service;

-- A line is written only onto an open tab, and a removal takes an order
-- line down to nothing at most.
--
-- Checked when the line is inserted: both are facts of that moment.
-- FOR SHARE on the tab's row makes a payment that runs at the same time
-- wait for this transaction, so that what is charged includes this
-- line. (The services also hold the table's row locked across both;
-- this is for anyone who does not.) The lock clause needs UPDATE on
-- some column of app.tabs, which the application roles have.
--
-- A removal that names a line of another tab is the foreign key's to
-- report; here it is simply not found, and let through to it.

create or replace function app.check_tab_line_consistency() returns trigger
  language plpgsql
  security invoker
  set search_path = app, pg_catalog
as $$
declare
  v_status text;
  v_ordered integer;
  v_removed integer;
begin
  select status into v_status
  from app.tabs
  where id = new.tab_id
  for share;

  if not found then
    -- The foreign key reports a tab that does not exist. Under RLS a
    -- tab of another tenant is not visible here, and is refused too.
    raise exception 'Tab line % names a tab that cannot be read', new.id
      using errcode = '23000', constraint = 'tab_lines_consistency_check';
  end if;

  if v_status <> 'open' then
    raise exception 'Tab line % cannot be written onto tab %, which is %',
      new.id, new.tab_id, v_status
      using errcode = '23000', constraint = 'tab_lines_consistency_check';
  end if;

  if new.removes_line_id is not null then
    select quantity into v_ordered
    from app.tab_lines
    where id = new.removes_line_id and tab_id = new.tab_id;

    if found then
      if v_ordered <= 0 then
        raise exception 'Tab line % removes line %, which is itself a removal',
          new.id, new.removes_line_id
          using errcode = '23000', constraint = 'tab_lines_consistency_check';
      end if;

      select coalesce(sum(quantity), 0) into v_removed
      from app.tab_lines
      where removes_line_id = new.removes_line_id;

      if v_ordered + v_removed + new.quantity < 0 then
        raise exception 'Tab line % takes more from line % than is left of it',
          new.id, new.removes_line_id
          using errcode = '23000', constraint = 'tab_lines_consistency_check';
      end if;
    end if;
  end if;

  return new;
end;
$$;

create trigger tab_lines_consistency_check
  before insert on app.tab_lines
  for each row
  execute function app.check_tab_line_consistency();
