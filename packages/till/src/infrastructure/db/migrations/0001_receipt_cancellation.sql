-- Cancelling a receipt (storno), and the cross-row check on receipts.
--
-- A receipt is never edited. What was rung up wrongly is cancelled by a
-- second receipt that takes the first one back: the same lines with
-- negative amounts, the next number of the same sequence, fiscalized
-- like any other. See docs/modules/till.md, "Cancelling a receipt", and
-- ADR 0022, "Cancelling a receipt (2026-12-08)".
--
-- This migration:
--   1. gives a receipt a kind (sale or cancellation), and a cancellation
--      the receipt it cancels and the reason;
--   2. lets amounts and quantities be negative, on cancellations only;
--   3. adds the check, made when a transaction commits, that the rows of
--      a receipt agree with each other. Until now one service wrote
--      receipts and a test was the guard; with a second code path the
--      database holds the rule itself.

-- ============================================================================
-- 1. app.receipts: kind, the cancelled receipt, the reason
-- ============================================================================

-- Every receipt issued so far is a sale. The default is only for this
-- backfill and is dropped again below: the service always says which
-- kind it is writing.
--
-- The CHECK is paired with RECEIPT_KINDS in
--   packages/till/src/domain/receipt.ts
-- Adding a kind (per ADR 0012) means updating that constant and a new
-- migration that drops and recreates receipts_kind_check, and looks at
-- every CHECK below that names a kind.
alter table app.receipts
  add column kind text not null default 'sale'
    constraint receipts_kind_check
    check (kind in ('sale', 'cancellation'));

alter table app.receipts
  alter column kind drop default;

alter table app.receipts
  -- On a cancellation: the receipt it cancels. Null on a sale.
  add column cancels_receipt_id uuid,
  -- On a cancellation: why, in the words of whoever cancelled. Stored
  -- trimmed. The length limit is paired with
  -- CANCELLATION_REASON_MAX_LENGTH in packages/till/src/domain/receipt.ts
  add column cancellation_reason text;

alter table app.receipts
  -- A cancellation names what it cancels and says why; a sale does neither.
  add constraint receipts_cancellation_consistency_check
    check (
      (kind = 'cancellation') = (cancels_receipt_id is not null)
      and (kind = 'cancellation') = (cancellation_reason is not null)
    ),

  add constraint receipts_cancellation_reason_check
    check (
      cancellation_reason is null
      or (
        cancellation_reason = btrim(cancellation_reason, E' \t\n\r')
        and char_length(cancellation_reason) between 1 and 500
      )
    ),

  add constraint receipts_not_own_cancellation_check
    check (cancels_receipt_id is null or cancels_receipt_id <> id);

-- ============================================================================
-- 2. Signs: positive on a sale, negative on a cancellation
-- ============================================================================

-- Migration 0000 said a receipt's total is positive and announced that
-- cancelling would revisit it. A receipt for nothing is still not
-- issued, in either direction.
alter table app.receipts
  drop constraint receipts_total_positive_check,

  add constraint receipts_total_sign_check
    check (
      (kind = 'sale' and total > 0)
      or (kind = 'cancellation' and total < 0)
    ),

  -- The parts never point the other way from the total. (A part can be
  -- zero: no consumption tax on food.)
  add constraint receipts_parts_sign_check
    check (
      (kind = 'sale' and total_net >= 0 and total_vat >= 0 and total_consumption_tax >= 0)
      or (
        kind = 'cancellation'
        and total_net <= 0
        and total_vat <= 0
        and total_consumption_tax <= 0
      )
    );

-- A line of a cancellation carries the quantity of the line it takes
-- back with the opposite sign; the unit price stays what it was and
-- stays non-negative, so line_total = unit_price * quantity still holds
-- and comes out negative. The limit is paired with
-- RECEIPT_LINE_QUANTITY_MAX in packages/till/src/domain/receipt.ts
--
-- That a sale's quantities are positive and a cancellation's negative
-- needs the receipt's kind, which is another row: the commit-time check
-- below holds it.
alter table app.receipt_lines
  drop constraint receipt_lines_quantity_check,

  add constraint receipt_lines_quantity_check
    check (quantity between -9999 and 9999 and quantity <> 0);

-- ============================================================================
-- 3. A cancellation and the receipt it cancels
-- ============================================================================

-- Composite-FK target: lets a cancellation be required to sit in the
-- business unit, and on the cash register, of the receipt it cancels.
create unique index receipts_id_unit_cash_register_unique
  on app.receipts (id, business_unit_id, cash_register_id);

alter table app.receipts
  -- The cancelled receipt exists, belongs to the same business unit, and
  -- was issued on the same cash register (ADR 0022: a cancellation is
  -- issued on the register that issued the receipt, because the ledger
  -- entry of a cash sale names its register and the reversal copies it).
  -- MATCH SIMPLE: a sale, whose cancels_receipt_id is null, is not
  -- checked. Cancelling from another register would start by replacing
  -- this constraint.
  add constraint receipts_cancels_receipt_fk
    foreign key (cancels_receipt_id, business_unit_id, cash_register_id)
    references app.receipts(id, business_unit_id, cash_register_id) match simple;

-- A receipt is cancelled at most once. Also what answers "which receipt
-- cancelled this one?". Partial: almost no receipt is a cancellation.
create unique index receipts_cancels_receipt_unique
  on app.receipts (tenant_id, cancels_receipt_id)
  where cancels_receipt_id is not null;

-- "The cancellations of this unit", for the owner's list.
create index receipts_tenant_unit_cancellations_idx
  on app.receipts (tenant_id, business_unit_id, issued_at desc)
  where kind = 'cancellation';

-- ============================================================================
-- 4. The rows of a receipt agree with each other
-- ============================================================================
--
-- The second function and deferred constraint trigger in the codebase.
-- The canonical form, with the reasons for each choice, is the balance
-- trigger in packages/financial, migration 0015: deferred to commit
-- because a receipt is written with several statements and is only
-- whole at the end; FOR EACH ROW because a constraint trigger must be,
-- with a function that looks at the whole receipt each time, so that
-- firing once per row is merely repetitive; SECURITY INVOKER so that it
-- sees what the writer sees, under RLS; a pinned search_path.
--
-- What it holds, for the receipt a changed row belongs to:
--   - it has at least one line and at least one tax line;
--   - its lines add up to its total, and its tax lines to its total and
--     to each of the three parts;
--   - every quantity is positive on a sale and negative on a
--     cancellation;
--   - a cancellation cancels a sale, in the same currency, paid the
--     same way, and its total and parts are the negatives of that
--     sale's.
--
-- What it does not hold: that the lines of a cancellation are, one by
-- one, the lines of the cancelled receipt. The service copies them; the
-- totals above are what the tax authority and the ledger see.
--
-- A receipt that no longer exists is not checked. Receipts are never
-- deleted by the application (it has no such grant); test clean-up
-- deletes them as the superuser, children first, in one transaction,
-- and by commit there is nothing left to compare.
--
-- Error code 23000 (integrity_constraint_violation) with the constraint
-- name 'receipts_consistency_check', like the balance trigger.

create or replace function app.check_receipt_consistency() returns trigger
  language plpgsql
  security invoker
  set search_path = app, pg_catalog
as $$
declare
  v_receipt_id uuid;
  v_receipt app.receipts%rowtype;
  v_cancelled app.receipts%rowtype;
  v_line_count bigint;
  v_line_total bigint;
  v_wrong_sign bigint;
  v_tax_count bigint;
  v_gross bigint;
  v_net bigint;
  v_vat bigint;
  v_consumption_tax bigint;
begin
  if tg_table_name = 'receipts' then
    v_receipt_id := new.id;
  else
    v_receipt_id := coalesce(new.receipt_id, old.receipt_id);
  end if;

  select * into v_receipt from app.receipts where id = v_receipt_id;
  if not found then
    return null;
  end if;

  select
    count(*),
    coalesce(sum(line_total), 0),
    count(*) filter (
      where (v_receipt.kind = 'sale' and quantity < 0)
         or (v_receipt.kind = 'cancellation' and quantity > 0)
    )
  into v_line_count, v_line_total, v_wrong_sign
  from app.receipt_lines
  where receipt_id = v_receipt_id;

  select
    count(*),
    coalesce(sum(gross), 0),
    coalesce(sum(net), 0),
    coalesce(sum(vat), 0),
    coalesce(sum(consumption_tax), 0)
  into v_tax_count, v_gross, v_net, v_vat, v_consumption_tax
  from app.receipt_taxes
  where receipt_id = v_receipt_id;

  if v_line_count = 0 or v_tax_count = 0 then
    raise exception 'Receipt % has % lines and % tax lines; it needs at least one of each',
      v_receipt_id, v_line_count, v_tax_count
      using errcode = '23000', constraint = 'receipts_consistency_check';
  end if;

  if v_line_total <> v_receipt.total then
    raise exception 'Receipt %: lines add up to %, total is %',
      v_receipt_id, v_line_total, v_receipt.total
      using errcode = '23000', constraint = 'receipts_consistency_check';
  end if;

  if v_gross <> v_receipt.total
     or v_net <> v_receipt.total_net
     or v_vat <> v_receipt.total_vat
     or v_consumption_tax <> v_receipt.total_consumption_tax then
    raise exception 'Receipt %: tax lines (gross %, net %, vat %, consumption tax %) do not add up to its totals',
      v_receipt_id, v_gross, v_net, v_vat, v_consumption_tax
      using errcode = '23000', constraint = 'receipts_consistency_check';
  end if;

  if v_wrong_sign > 0 then
    raise exception 'Receipt % is a % and has % lines with a quantity of the wrong sign',
      v_receipt_id, v_receipt.kind, v_wrong_sign
      using errcode = '23000', constraint = 'receipts_consistency_check';
  end if;

  if v_receipt.kind = 'cancellation' then
    select * into v_cancelled from app.receipts where id = v_receipt.cancels_receipt_id;
    if not found then
      -- The foreign key says it exists; under RLS it must also be
      -- visible, which it is to anyone who can see the cancellation.
      raise exception 'Receipt % cancels a receipt that cannot be read', v_receipt_id
        using errcode = '23000', constraint = 'receipts_consistency_check';
    end if;

    if v_cancelled.kind <> 'sale' then
      raise exception 'Receipt % cancels receipt %, which is not a sale',
        v_receipt_id, v_cancelled.id
        using errcode = '23000', constraint = 'receipts_consistency_check';
    end if;

    if v_cancelled.currency <> v_receipt.currency
       or v_cancelled.payment_method <> v_receipt.payment_method
       or v_cancelled.total <> -v_receipt.total
       or v_cancelled.total_net <> -v_receipt.total_net
       or v_cancelled.total_vat <> -v_receipt.total_vat
       or v_cancelled.total_consumption_tax <> -v_receipt.total_consumption_tax then
      raise exception 'Receipt % is not the negative of receipt %, which it cancels',
        v_receipt_id, v_cancelled.id
        using errcode = '23000', constraint = 'receipts_consistency_check';
    end if;
  end if;

  return null;
end;
$$;

-- On a receipt: when it is inserted. Its totals and kind cannot change
-- afterwards for the application (no such grant), and an update of the
-- fiscal record need not repeat the check.
create constraint trigger receipts_consistency_check
  after insert on app.receipts
  deferrable initially deferred
  for each row
  execute function app.check_receipt_consistency();

create constraint trigger receipt_lines_consistency_check
  after insert or update or delete on app.receipt_lines
  deferrable initially deferred
  for each row
  execute function app.check_receipt_consistency();

create constraint trigger receipt_taxes_consistency_check
  after insert or update or delete on app.receipt_taxes
  deferrable initially deferred
  for each row
  execute function app.check_receipt_consistency();
