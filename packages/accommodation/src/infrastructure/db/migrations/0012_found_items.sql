-- Accommodation, migration 0012: found items (lost and found).
--
-- Rules: docs/modules/accommodation.md, "FoundItem";
-- docs/adr/0024-accommodation-reservations.md, "Lost and found
-- (2026-12-23)", which opens with what the Property Act asks of a
-- finder (Zakon o vlasništvu i drugim stvarnim pravima, čl. 134-139).
--
-- A found item is a record of something that is not the venue's: what
-- it is, where it was found, where it is kept, and how it ended. It is
-- kept until it is returned to its owner, handed over to the police, or
-- disposed of, and it ends once.
--
-- No `is_active` and no `deactivated_at`: an item has a status and is
-- never deleted, the carve-out a Period has (ADR 0015).

create table app.found_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  business_unit_id uuid not null,

  -- What was found, in words. It can name a person ("passport of ..."):
  -- personal data, never logged. The length is paired with
  -- FOUND_ITEM_DESCRIPTION_MAX_LENGTH in
  --   packages/accommodation/src/domain/found-item.ts
  -- Changing a bound means a new migration that replaces the check and
  -- the constant in the same commit.
  description text not null
    constraint found_items_description_check
    check (description = btrim(description) and char_length(description) between 1 and 200),

  -- The room it was found in. Empty for a public area.
  room_id uuid,

  -- The stay that last left that room when the item was registered: a
  -- fact about the room, set by the module and never by a caller. It is
  -- stored because a room's last stay changes with every departure.
  reservation_id uuid,

  -- Where it is kept. Paired with FOUND_ITEM_STORAGE_MAX_LENGTH in the
  -- same file.
  storage text not null
    constraint found_items_storage_check
    check (storage = btrim(storage) and char_length(storage) between 1 and 100),

  -- Paired with FOUND_ITEM_STATUSES in
  --   packages/accommodation/src/infrastructure/db/tables/found-items.ts
  -- Change both, in a new migration. `stored`, `returned` and
  -- `disposed` are the frontend's strings; `handed-over` (to the
  -- police) is this module's.
  status text not null default 'stored'
    constraint found_items_status_check
    check (status in ('stored', 'returned', 'handed-over', 'disposed')),

  -- When it was registered, by the module's clock, and which signed-in
  -- user registered it.
  found_at timestamptz not null,
  found_by uuid not null,

  -- How it ended: when, which signed-in user said so, and to whom it
  -- went or how. The note can name a person: personal data, never
  -- logged. Its length is paired with
  -- FOUND_ITEM_CLOSING_NOTE_MAX_LENGTH in the domain file.
  closed_at timestamptz,
  closed_by uuid,
  closing_note text
    constraint found_items_closing_note_check
    check (
      closing_note is null
      or (closing_note = btrim(closing_note) and char_length(closing_note) between 1 and 300)
    ),

  -- The client's own id for the request that registered it.
  client_request_id uuid not null,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Kept exactly while it has not ended, and ended by someone.
  constraint found_items_closed_consistency_check
    check (
      (closed_at is not null) = (status <> 'stored')
      and (closed_by is not null) = (closed_at is not null)
      and (closing_note is null or closed_at is not null)
    ),
  -- An item that went to someone says to whom.
  constraint found_items_closing_note_required_check
    check (status not in ('returned', 'handed-over') or closing_note is not null),
  -- A stay is named only for an item found in a room.
  constraint found_items_stay_needs_room_check
    check (reservation_id is null or room_id is not null),

  constraint found_items_room_in_business_unit_fk
    foreign key (room_id, business_unit_id)
    references app.rooms(id, business_unit_id),
  constraint found_items_reservation_in_business_unit_fk
    foreign key (reservation_id, business_unit_id)
    references app.room_reservations(id, business_unit_id)
);

-- A request repeated by a client that did not see the answer registers
-- no second item.
create unique index found_items_client_request_unique
  on app.found_items (tenant_id, business_unit_id, client_request_id);

-- A venue's list: what is kept, and the newest found first.
create index found_items_tenant_unit_status_found_idx
  on app.found_items (tenant_id, business_unit_id, status, found_at desc);

-- What was found after one stay.
create index found_items_tenant_reservation_idx
  on app.found_items (tenant_id, reservation_id)
  where reservation_id is not null;

-- An item ends once: a row that is no longer `stored` does not change,
-- for anyone. The grants below limit the application roles to the
-- columns that may change at all; this holds the other half.
--
-- SECURITY INVOKER with a pinned search_path, the form of
-- app.check_transaction_balance (financial migration 0015).
create function app.refuse_change_to_closed_found_item()
returns trigger
language plpgsql
security invoker
set search_path = app, pg_catalog
as $$
begin
  if old.status <> 'stored' then
    raise exception 'Found item % has ended and does not change', old.id
      using errcode = '23000', constraint = 'found_items_closed_immutable';
  end if;
  return new;
end;
$$;

create trigger found_items_closed_immutable
  before update on app.found_items
  for each row
  execute function app.refuse_change_to_closed_found_item();

alter table app.found_items enable row level security;

create policy tenant_isolation on app.found_items
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- An item is written and read. Of an item only its words and its ending
-- change: where it was found, when, by whom and the stay it names are
-- fixed. No delete (ADR 0009).
grant select, insert on app.found_items to app_user, app_service;
grant update (
  description,
  storage,
  status,
  closed_at,
  closed_by,
  closing_note,
  updated_at
) on app.found_items to app_user, app_service;
