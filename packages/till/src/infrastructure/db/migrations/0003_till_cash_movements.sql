-- Cash movements: cash put into or taken out of a register's drawer
-- during a shift, without a sale. See docs/modules/till.md,
-- "CashMovement", and ADR 0022, "Cash movements (2026-12-08)".
--
-- This migration:
--   1. gives the till's settings the two accounts cash movements are
--      booked to;
--   2. creates app.till_cash_movements;
--   3. refuses a movement for a closed shift, and a reversal that is
--      not the opposite of what it reverses.

-- ============================================================================
-- 1. app.till_settings: the safe account and the paid-out account
-- ============================================================================

alter table app.till_settings
  -- Where cash taken out of a drawer goes, and where cash brought into
  -- one comes from: the safe. Nullable: a venue that never moves cash
  -- this way sets neither of the two, and the kinds of movement that
  -- need an account that is not set are refused by the service.
  add column safe_account_id uuid,
  -- What cash paid out of a drawer is booked to. One account for all of
  -- it, for the accountant to sort.
  add column paid_out_account_id uuid;

alter table app.till_settings
  -- Each belongs to the unit's legal entity, like the four accounts of
  -- migration 0000. MATCH SIMPLE: an account that is not set is not
  -- checked. That it is active, postable and of the right type (the
  -- safe an asset account, paid-out an expense account) is the
  -- service's check when it is set, and the ledger's at every posting.
  add constraint till_settings_safe_account_in_legal_entity_fk
    foreign key (safe_account_id, legal_entity_id)
    references app.accounts(id, legal_entity_id) match simple,
  add constraint till_settings_paid_out_account_in_legal_entity_fk
    foreign key (paid_out_account_id, legal_entity_id)
    references app.accounts(id, legal_entity_id) match simple;

-- ============================================================================
-- 2. app.till_cash_movements
-- ============================================================================

create table app.till_cash_movements (
  -- The service asks the database for this id before the insert, as for
  -- a receipt: the ledger entry is posted first and names the movement
  -- as its cause.
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  business_unit_id uuid not null,
  -- The unit's legal entity, denormalized for the FK to the ledger entry.
  legal_entity_id uuid not null,
  till_register_id uuid not null,

  -- The till shift it happened in. The composite FK below makes it a
  -- shift of this register; the trigger below makes it an open one.
  shift_id uuid not null,

  -- The CHECK is paired with CASH_MOVEMENT_KINDS in
  --   packages/till/src/domain/cash-movement.ts
  -- Adding a kind (per ADR 0012) means updating that constant and a new
  -- migration that drops and recreates till_cash_movements_kind_check,
  -- and deciding how the new kind counts in a shift's expected cash.
  kind text not null
    constraint till_cash_movements_kind_check
    check (kind in ('to_safe', 'from_safe', 'paid_out')),

  -- The register's currency. Paired with CURRENCY_EXPONENTS in
  -- packages/core/src/values/currency.ts, like every currency CHECK.
  currency text not null
    constraint till_cash_movements_currency_check
    check (currency in ('EUR', 'USD', 'HRK', 'GBP', 'CHF')),

  -- Integer minor units. Positive on a movement; negative on the record
  -- that reverses one, so that the sum over a shift is what actually
  -- moved. Which way the cash went is the kind's business, not the
  -- sign's.
  amount bigint not null,

  -- What for. Required for a payout. Stored trimmed. The length limit is
  -- paired with CASH_MOVEMENT_TEXT_MAX_LENGTH in
  --   packages/till/src/domain/cash-movement.ts
  description text,

  -- When, from the server's clock, and by whom. The name is copied.
  occurred_at timestamptz not null,
  staff_member_id uuid not null
    constraint till_cash_movements_staff_member_fk
    references app.staff_members(id),
  staff_name text not null,

  -- The client's own id for the request, so that a repeat records
  -- nothing new.
  client_request_id uuid not null,

  -- The ledger entry. NOT NULL: a movement that is not booked does not
  -- exist.
  transaction_id uuid not null,

  -- On a reversal only: the movement it takes back, and why.
  reverses_movement_id uuid,
  reversal_reason text,

  -- No updated_at, no is_active: a row is written once. The grants
  -- below give the application nothing but SELECT and INSERT.

  created_at timestamptz not null default now(),

  constraint till_cash_movements_staff_name_check
    check (char_length(staff_name) between 1 and 120),

  -- A movement is positive, its reversal negative, and neither is zero.
  constraint till_cash_movements_amount_sign_check
    check (
      (reverses_movement_id is null and amount > 0)
      or (reverses_movement_id is not null and amount < 0)
    ),

  -- A reversal says what it reverses and why; a movement does neither.
  constraint till_cash_movements_reversal_consistency_check
    check ((reverses_movement_id is null) = (reversal_reason is null)),

  constraint till_cash_movements_not_own_reversal_check
    check (reverses_movement_id is null or reverses_movement_id <> id),

  constraint till_cash_movements_description_check
    check (
      description is null
      or (
        description = btrim(description, E' \t\n\r')
        and char_length(description) between 1 and 500
      )
    ),

  -- A payout says what it was for. (Its reversal carries the same text.)
  constraint till_cash_movements_paid_out_description_check
    check (kind <> 'paid_out' or description is not null),

  constraint till_cash_movements_reversal_reason_check
    check (
      reversal_reason is null
      or (
        reversal_reason = btrim(reversal_reason, E' \t\n\r')
        and char_length(reversal_reason) between 1 and 500
      )
    ),

  constraint till_cash_movements_business_unit_in_legal_entity_fk
    foreign key (business_unit_id, legal_entity_id)
    references app.business_units(id, legal_entity_id),

  -- The register exists and belongs to this business unit.
  constraint till_cash_movements_register_in_business_unit_fk
    foreign key (till_register_id, business_unit_id)
    references app.till_registers(id, business_unit_id),

  -- The shift exists and is a shift of this register.
  constraint till_cash_movements_shift_of_register_fk
    foreign key (shift_id, till_register_id)
    references app.till_shifts(id, till_register_id),

  -- The ledger entry exists and belongs to the movement's legal entity.
  constraint till_cash_movements_transaction_in_legal_entity_fk
    foreign key (transaction_id, legal_entity_id)
    references app.transactions(id, legal_entity_id)
);

-- Composite-FK target: a reversal is in the shift of what it reverses.
create unique index till_cash_movements_id_shift_unique
  on app.till_cash_movements (id, shift_id);

alter table app.till_cash_movements
  -- The reversed movement exists and happened in the same shift. A
  -- movement is reversed only while its shift is open (the service's
  -- rule), and a register has one open shift, so the two are always in
  -- the same one. MATCH SIMPLE: a movement, whose reverses_movement_id
  -- is null, is not checked.
  add constraint till_cash_movements_reverses_in_shift_fk
    foreign key (reverses_movement_id, shift_id)
    references app.till_cash_movements(id, shift_id) match simple;

-- A movement is reversed at most once. Also what answers "was this one
-- reversed, and by what?".
create unique index till_cash_movements_reverses_unique
  on app.till_cash_movements (tenant_id, reverses_movement_id)
  where reverses_movement_id is not null;

-- The same request sent twice records one movement.
create unique index till_cash_movements_unit_client_request_unique
  on app.till_cash_movements (tenant_id, business_unit_id, client_request_id);

-- A ledger entry belongs to one movement.
create unique index till_cash_movements_transaction_unique
  on app.till_cash_movements (tenant_id, transaction_id);

-- "The movements of this shift": its totals, and what is expected in
-- the drawer.
create index till_cash_movements_tenant_shift_idx
  on app.till_cash_movements (tenant_id, shift_id);

-- The listing: a unit's movements, newest first.
create index till_cash_movements_tenant_unit_occurred_idx
  on app.till_cash_movements (tenant_id, business_unit_id, occurred_at desc, id desc);

alter table app.till_cash_movements enable row level security;

create policy tenant_isolation on app.till_cash_movements
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- Written once and never again: no UPDATE, no DELETE. A wrong movement
-- is reversed by another row.
grant select, insert on app.till_cash_movements to app_user, app_service;

-- ============================================================================
-- 3. Only into an open shift; a reversal is the opposite of a movement
-- ============================================================================
--
-- Checked when the row is inserted, like the shift of a receipt
-- (migration 0002, where the reasons for FOR SHARE and for not
-- comparing timestamps are given).
--
-- For a reversal it also holds what a row-level CHECK cannot, because
-- it is about another row: the row it reverses is a movement and not
-- itself a reversal, of the same kind and currency, and the amounts
-- are opposite. (That the two are in the same shift is the foreign key
-- above; that a movement is reversed once is the unique index.)
--
-- Error code 23000 with the constraint name
-- 'till_cash_movements_consistency_check'.

create or replace function app.check_till_cash_movement() returns trigger
  language plpgsql
  security invoker
  set search_path = app, pg_catalog
as $$
declare
  v_closed_at timestamptz;
  v_reversed app.till_cash_movements%rowtype;
begin
  select closed_at into v_closed_at
  from app.till_shifts
  where id = new.shift_id
  for share;

  if not found then
    raise exception 'Cash movement % names a till shift that cannot be read', new.id
      using errcode = '23000', constraint = 'till_cash_movements_consistency_check';
  end if;
  if v_closed_at is not null then
    raise exception 'Cash movement % cannot be recorded in till shift %, which is closed',
      new.id, new.shift_id
      using errcode = '23000', constraint = 'till_cash_movements_consistency_check';
  end if;

  if new.reverses_movement_id is not null then
    select * into v_reversed
    from app.till_cash_movements
    where id = new.reverses_movement_id;

    if not found then
      raise exception 'Cash movement % reverses a movement that cannot be read', new.id
        using errcode = '23000', constraint = 'till_cash_movements_consistency_check';
    end if;
    if v_reversed.reverses_movement_id is not null then
      raise exception 'Cash movement % reverses %, which is itself a reversal',
        new.id, v_reversed.id
        using errcode = '23000', constraint = 'till_cash_movements_consistency_check';
    end if;
    if v_reversed.kind <> new.kind
       or v_reversed.currency <> new.currency
       or v_reversed.amount <> -new.amount then
      raise exception 'Cash movement % is not the opposite of %, which it reverses',
        new.id, v_reversed.id
        using errcode = '23000', constraint = 'till_cash_movements_consistency_check';
    end if;
  end if;

  return new;
end;
$$;

create trigger till_cash_movements_consistency_check
  before insert on app.till_cash_movements
  for each row
  execute function app.check_till_cash_movement();
