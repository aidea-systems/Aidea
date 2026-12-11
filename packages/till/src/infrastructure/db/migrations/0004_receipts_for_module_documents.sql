-- Receipts for another module's document. See docs/modules/till.md,
-- "A receipt for another module's document", and ADR 0022, section
-- "Receipts for another module's document" (the first user is a hotel
-- guest's bill, ADR 0025).
--
-- Three additions, none of which touches a receipt that exists:
--
--   1. a receipt can name the document it was issued for;
--   2. a line need not be a catalog article;
--   3. a line can be a pass-through amount: neither revenue nor a base
--      for VAT, owed to a liability account. A receipt keeps what such
--      lines come to as a fourth part of its total.
--
-- Every receipt issued before this has a pass-through part of zero, no
-- document, and an article and a tax class on every line, which is
-- what the constraints below require of a sale over the counter.

-- ============================================================================
-- 1. app.receipts: the fourth part, and the document
-- ============================================================================

alter table app.receipts
  -- What the pass-through lines of the receipt come to (minor units).
  -- Negative on a cancellation, like the other parts.
  add column total_pass_through bigint not null default 0,

  -- Set together when the receipt was issued for another module's
  -- document: that module's key and the document's id. The ledger names
  -- the cause of an entry the same way (financial migration 0019). The
  -- format is the one a module key has everywhere: MODULE_KEY_PATTERN in
  --   packages/core/src/runtime/module-registry.ts
  add column source_module text,
  add column source_id uuid,

  drop constraint receipts_totals_add_up_check,
  add constraint receipts_totals_add_up_check
    check (total = total_net + total_vat + total_consumption_tax + total_pass_through),

  -- The parts never point the other way from the total.
  drop constraint receipts_parts_sign_check,
  add constraint receipts_parts_sign_check
    check (
      (
        kind = 'sale'
        and total_net >= 0
        and total_vat >= 0
        and total_consumption_tax >= 0
        and total_pass_through >= 0
      )
      or (
        kind = 'cancellation'
        and total_net <= 0
        and total_vat <= 0
        and total_consumption_tax <= 0
        and total_pass_through <= 0
      )
    ),

  add constraint receipts_source_consistency_check
    check ((source_module is null) = (source_id is null)),

  add constraint receipts_source_module_format_check
    check (source_module is null or source_module ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$');

-- A document has one receipt. (A cancellation names no document: it
-- names the receipt it cancels.)
create unique index receipts_source_document_unique
  on app.receipts (tenant_id, source_module, source_id)
  where source_module is not null;

-- ============================================================================
-- 2. app.receipt_lines: not only articles
-- ============================================================================

alter table app.receipt_lines
  -- Empty on a line of a receipt for another module's document: the
  -- module described the line, and `article_name` holds its words.
  alter column article_id drop not null,

  -- Empty on a pass-through line, and only there.
  alter column tax_class_id drop not null,

  -- On a pass-through line: the liability account the amount is owed
  -- to, as the issuing module named it. That it is an account of the
  -- receipt's legal entity is checked by the service when the receipt
  -- is issued, and again by the ledger, whose entry credits it.
  add column pass_through_account_id uuid
    constraint receipt_lines_pass_through_account_fk
    references app.accounts(id),

  -- A line is taxed, with a tax class, or it is a pass-through amount,
  -- with an account, no article and no tax.
  add constraint receipt_lines_kind_consistency_check
    check (
      (pass_through_account_id is null and tax_class_id is not null)
      or (
        pass_through_account_id is not null
        and tax_class_id is null
        and article_id is null
        and vat_rate_bp = 0
        and consumption_tax_rate_bp = 0
      )
    );

-- ============================================================================
-- 3. The rows of a receipt agree with each other, with a fourth part
-- ============================================================================
--
-- The function of migration 0001, replaced. The three triggers that
-- call it stay as they are. What it holds now, for the receipt a
-- changed row belongs to:
--
--   - it has at least one line, and at least one tax line unless
--     everything on it is a pass-through amount;
--   - its lines add up to its total, and its pass-through lines to its
--     pass-through part;
--   - its tax lines add up to its total less the pass-through part, and
--     to each of the other three parts;
--   - every quantity is positive on a sale and negative on a
--     cancellation;
--   - a line without an article is only on a receipt for another
--     module's document, or on the cancellation of one;
--   - a cancellation cancels a sale, in the same currency, paid the
--     same way, and its total and four parts are the negatives of that
--     sale's.
--
-- Everything else said of it in migration 0001 still holds.

create or replace function app.check_receipt_consistency() returns trigger
  language plpgsql
  security invoker
  set search_path = app, pg_catalog
as $$
declare
  v_receipt_id uuid;
  v_receipt app.receipts%rowtype;
  v_cancelled app.receipts%rowtype;
  v_for_document boolean;
  v_line_count bigint;
  v_line_total bigint;
  v_pass_through bigint;
  v_wrong_sign bigint;
  v_without_article bigint;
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

  v_for_document := v_receipt.source_module is not null;
  if v_receipt.kind = 'cancellation' then
    select * into v_cancelled from app.receipts where id = v_receipt.cancels_receipt_id;
    if not found then
      -- The foreign key says it exists; under RLS it must also be
      -- visible, which it is to anyone who can see the cancellation.
      raise exception 'Receipt % cancels a receipt that cannot be read', v_receipt_id
        using errcode = '23000', constraint = 'receipts_consistency_check';
    end if;
    v_for_document := v_cancelled.source_module is not null;
  end if;

  select
    count(*),
    coalesce(sum(line_total), 0),
    coalesce(sum(line_total) filter (where pass_through_account_id is not null), 0),
    count(*) filter (
      where (v_receipt.kind = 'sale' and quantity < 0)
         or (v_receipt.kind = 'cancellation' and quantity > 0)
    ),
    count(*) filter (where article_id is null)
  into v_line_count, v_line_total, v_pass_through, v_wrong_sign, v_without_article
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

  if v_line_count = 0 then
    raise exception 'Receipt % has no lines; it needs at least one', v_receipt_id
      using errcode = '23000', constraint = 'receipts_consistency_check';
  end if;

  if v_tax_count = 0 and v_receipt.total <> v_receipt.total_pass_through then
    raise exception 'Receipt % has no tax lines, and not everything on it is a pass-through amount',
      v_receipt_id
      using errcode = '23000', constraint = 'receipts_consistency_check';
  end if;

  if v_line_total <> v_receipt.total then
    raise exception 'Receipt %: lines add up to %, total is %',
      v_receipt_id, v_line_total, v_receipt.total
      using errcode = '23000', constraint = 'receipts_consistency_check';
  end if;

  if v_pass_through <> v_receipt.total_pass_through then
    raise exception 'Receipt %: pass-through lines add up to %, its pass-through part is %',
      v_receipt_id, v_pass_through, v_receipt.total_pass_through
      using errcode = '23000', constraint = 'receipts_consistency_check';
  end if;

  if v_gross <> v_receipt.total - v_receipt.total_pass_through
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

  if v_without_article > 0 and not v_for_document then
    raise exception 'Receipt % has % lines without an article and is not for another module''s document',
      v_receipt_id, v_without_article
      using errcode = '23000', constraint = 'receipts_consistency_check';
  end if;

  if v_receipt.kind = 'cancellation' then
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
       or v_cancelled.total_consumption_tax <> -v_receipt.total_consumption_tax
       or v_cancelled.total_pass_through <> -v_receipt.total_pass_through then
      raise exception 'Receipt % is not the negative of receipt %, which it cancels',
        v_receipt_id, v_cancelled.id
        using errcode = '23000', constraint = 'receipts_consistency_check';
    end if;
  end if;

  return null;
end;
$$;
