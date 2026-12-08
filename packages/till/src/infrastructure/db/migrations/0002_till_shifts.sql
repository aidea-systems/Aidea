-- Till shifts: from counting the cash in a register's drawer in, to
-- counting it out. See docs/modules/till.md, "TillShift", and ADR 0022,
-- "Shifts (2026-12-08)".
--
-- This migration:
--   1. creates app.till_shifts;
--   2. makes a closed shift unchangeable;
--   3. gives every receipt the shift it was issued in, and refuses a
--      receipt for a shift that is closed.
--
-- The name: a *till shift*. A shift in the staff rota (who works when)
-- is another thing, belongs to a module that does not exist yet, and
-- will want the plain word.

-- ============================================================================
-- 1. app.till_shifts
-- ============================================================================

-- Composite-FK target on app.till_registers: a shift's business unit is
-- its register's. (Migration 0000 has a wider one that also carries the
-- cash register; a shift has no use for that column.)
create unique index till_registers_id_business_unit_unique
  on app.till_registers (id, business_unit_id);

create table app.till_shifts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Immutable after creation at the application layer, both.
  business_unit_id uuid not null,
  till_register_id uuid not null,

  -- The register's currency, copied when the shift is opened: every
  -- amount below is integer minor units of it. A cash register's
  -- currency never changes. The CHECK is paired with CURRENCY_EXPONENTS
  -- in packages/core/src/values/currency.ts and mirrors the CHECKs in
  -- the other modules; adding a currency recreates all of them
  -- (ADR 0012).
  currency text not null
    constraint till_shifts_currency_check
    check (currency in ('EUR', 'USD', 'HRK', 'GBP', 'CHF')),

  -- When, and by whom. The name is copied, like the operator's name on
  -- a receipt: it is what a report of this shift shows, whatever the
  -- person is called later.
  opened_at timestamptz not null,
  opened_by_staff_member_id uuid not null
    constraint till_shifts_opened_by_fk
    references app.staff_members(id),
  opened_by_name text not null,

  -- The cash in the drawer when the shift is opened, as counted by
  -- whoever opens it. Zero is allowed.
  opening_float bigint not null,

  -- Set together, once, when the shift is closed. Null while it is open.
  closed_at timestamptz,
  closed_by_staff_member_id uuid
    constraint till_shifts_closed_by_fk
    references app.staff_members(id),
  closed_by_name text,
  -- What should be in the drawer at closing: the float, plus cash sales,
  -- minus cash cancellations. Worked out and stored at that moment. It
  -- can be negative: a shift that paid back more than it took.
  expected_cash bigint,
  -- What was counted.
  counted_cash bigint,
  -- Required when the two differ. Stored trimmed. The length limit is
  -- paired with TILL_SHIFT_NOTE_MAX_LENGTH in
  --   packages/till/src/domain/till-shift.ts
  closing_note text,

  -- No is_active / deactivated_at and no updated_at: a shift is open
  -- until it is closed, and a closed shift does not change (see the
  -- trigger below). A documented carve-out from the usual columns, like
  -- app.staff_sessions.

  created_at timestamptz not null default now(),

  constraint till_shifts_opened_by_name_check
    check (char_length(opened_by_name) between 1 and 120),

  constraint till_shifts_opening_float_check
    check (opening_float >= 0),

  -- Open: none of the closing columns is set. Closed: when, who, the
  -- expected amount and the count are all set.
  constraint till_shifts_closing_consistency_check
    check (
      (
        closed_at is null
        and closed_by_staff_member_id is null
        and closed_by_name is null
        and expected_cash is null
        and counted_cash is null
        and closing_note is null
      )
      or (
        closed_at is not null
        and closed_by_staff_member_id is not null
        and closed_by_name is not null
        and expected_cash is not null
        and counted_cash is not null
      )
    ),

  constraint till_shifts_closed_after_opened_check
    check (closed_at is null or closed_at >= opened_at),

  constraint till_shifts_closed_by_name_check
    check (closed_by_name is null or char_length(closed_by_name) between 1 and 120),

  constraint till_shifts_counted_cash_check
    check (counted_cash is null or counted_cash >= 0),

  constraint till_shifts_closing_note_check
    check (
      closing_note is null
      or (
        closing_note = btrim(closing_note, E' \t\n\r')
        and char_length(closing_note) between 1 and 500
      )
    ),

  -- A count that differs from what was expected comes with a note.
  constraint till_shifts_note_for_difference_check
    check (counted_cash is null or counted_cash = expected_cash or closing_note is not null),

  -- "Register exists" and "business_unit_id is that register's unit".
  constraint till_shifts_register_in_business_unit_fk
    foreign key (till_register_id, business_unit_id)
    references app.till_registers(id, business_unit_id)
);

-- A register has at most one open shift. Also what answers "the open
-- shift of this register?", which every sale asks.
create unique index till_shifts_one_open_per_register
  on app.till_shifts (tenant_id, till_register_id)
  where closed_at is null;

-- Composite-FK target for receipts: a receipt's shift is a shift of the
-- receipt's own register.
create unique index till_shifts_id_register_unique
  on app.till_shifts (id, till_register_id);

-- The listing: a unit's shifts, newest first.
create index till_shifts_tenant_unit_opened_idx
  on app.till_shifts (tenant_id, business_unit_id, opened_at desc, id desc);

alter table app.till_shifts enable row level security;

create policy tenant_isolation on app.till_shifts
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- A shift is inserted when it is opened, and updated once, to close it:
-- UPDATE on the closing columns only, so the float and who opened it
-- cannot be rewritten. No DELETE.
grant select, insert on app.till_shifts to app_user, app_service;
grant update (
  closed_at,
  closed_by_staff_member_id,
  closed_by_name,
  expected_cash,
  counted_cash,
  closing_note
) on app.till_shifts to app_user, app_service;

-- ============================================================================
-- 2. A closed shift does not change
-- ============================================================================
--
-- The grants above let the closing columns be written; this makes sure
-- they are written once. A shift cannot be reopened and its count
-- cannot be corrected afterwards, by the application or by anyone else
-- going through SQL: the count is what was counted.
--
-- A plain BEFORE UPDATE row trigger, not a deferred one: the answer
-- does not depend on any other row, so there is nothing to wait for.
-- SECURITY INVOKER and a pinned search_path, as in the other trigger
-- functions (see packages/financial, migration 0015, for the reasons).

create or replace function app.refuse_change_to_closed_till_shift() returns trigger
  language plpgsql
  security invoker
  set search_path = app, pg_catalog
as $$
begin
  if old.closed_at is not null then
    raise exception 'Till shift % is closed and cannot be changed', old.id
      using errcode = '23000', constraint = 'till_shifts_closed_immutable';
  end if;
  return new;
end;
$$;

create trigger till_shifts_closed_immutable
  before update on app.till_shifts
  for each row
  execute function app.refuse_change_to_closed_till_shift();

-- ============================================================================
-- 3. Every receipt is issued in a shift
-- ============================================================================

-- NOT NULL, with nothing to backfill from: this statement fails if the
-- table holds a receipt. That is intended. The till has issued receipts
-- only in tests so far, and tests clean up after themselves; a database
-- where it fails holds receipts nobody decided how to treat, and that
-- has to be looked at, not papered over with an invented shift.
alter table app.receipts
  add column shift_id uuid not null;

alter table app.receipts
  -- The shift exists and is a shift of this receipt's register.
  add constraint receipts_shift_of_register_fk
    foreign key (shift_id, till_register_id)
    references app.till_shifts(id, till_register_id);

-- "The receipts of this shift": its totals, and what is expected in
-- the drawer.
create index receipts_tenant_shift_idx
  on app.receipts (tenant_id, shift_id);

-- A receipt cannot be written into a closed shift.
--
-- Checked when the receipt row is inserted, not at commit: whether the
-- shift is open is a fact of that moment. FOR SHARE on the shift's row
-- makes a close that runs at the same time wait for this transaction,
-- so that the shift's totals, which the close reads, already include
-- this receipt. (The service also holds the register's numbering lock
-- across both; this is for anyone who does not.) The lock clause needs
-- UPDATE on some column of the table, which the application roles have.
--
-- The times of the two rows are not compared. They come from the
-- application's clock, and two servers' clocks need not agree to the
-- millisecond; what must hold is the order of events, and that is what
-- the row lock gives.

create or replace function app.check_receipt_shift_is_open() returns trigger
  language plpgsql
  security invoker
  set search_path = app, pg_catalog
as $$
declare
  v_closed_at timestamptz;
begin
  select closed_at into v_closed_at
  from app.till_shifts
  where id = new.shift_id
  for share;

  if not found then
    -- The foreign key reports a shift that does not exist. Under RLS a
    -- shift of another tenant is not visible here, and is refused too.
    raise exception 'Receipt % names a till shift that cannot be read', new.id
      using errcode = '23000', constraint = 'receipts_shift_open_check';
  end if;

  if v_closed_at is not null then
    raise exception 'Receipt % cannot be issued in till shift %, which is closed',
      new.id, new.shift_id
      using errcode = '23000', constraint = 'receipts_shift_open_check';
  end if;
  return new;
end;
$$;

create trigger receipts_shift_open_check
  before insert on app.receipts
  for each row
  execute function app.check_receipt_shift_is_open();
