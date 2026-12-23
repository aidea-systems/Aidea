-- A receipt with a buyer. See docs/modules/till.md, "A receipt with a
-- buyer", and ADR 0022, section of that name: a business that pays by
-- cash or card may be issued a fiscalized receipt in its own name
-- instead of an e-invoice, and its OIB is then sent with the receipt
-- (Zakon o fiskalizaciji, NN 89/2025, čl. 39 and čl. 15 st. 6). An
-- invoice to a taxable person carries the buyer's name, address and OIB
-- (Zakon o PDV-u, čl. 79 st. 1 t. 3).
--
-- Three nullable columns, none of which touches a receipt that exists:
-- every receipt issued before this has no buyer, which the constraints
-- below allow.
--
-- No grant changes. The application roles have INSERT on the table as a
-- whole and UPDATE on the fiscal columns only (migration 0000), so a
-- buyer is written once, with the receipt, and cannot be changed
-- afterwards by them.

-- ============================================================================
-- 1. app.receipts: the buyer
-- ============================================================================

alter table app.receipts
  -- The buyer as the receipt names it, copied when the receipt is issued.
  -- Nothing else in the system holds a buyer: there is no register of
  -- companies behind these columns.
  add column buyer_name text,
  -- One line, as an address is written: street, postal code and town.
  add column buyer_address text,
  -- A Croatian OIB. It can be a person's (a sole trader's): personal
  -- data, never logged.
  add column buyer_oib text,

  -- All three or none.
  add constraint receipts_buyer_consistency_check
    check (
      (buyer_name is null and buyer_address is null and buyer_oib is null)
      or (buyer_name is not null and buyer_address is not null and buyer_oib is not null)
    ),

  -- Trimmed, and of the lengths the application takes. Paired with
  -- RECEIPT_BUYER_NAME_MAX_LENGTH and RECEIPT_BUYER_ADDRESS_MAX_LENGTH in
  --   packages/till-api/src/receipt-issuing.ts
  -- Changing a bound means a new migration that replaces these checks
  -- and the constants in the same commit.
  add constraint receipts_buyer_name_check
    check (
      buyer_name is null
      or (buyer_name = btrim(buyer_name) and char_length(buyer_name) between 1 and 200)
    ),
  add constraint receipts_buyer_address_check
    check (
      buyer_address is null
      or (buyer_address = btrim(buyer_address) and char_length(buyer_address) between 1 and 300)
    ),

  -- The shape only, as for the operator's OIB (migration 0000): the
  -- checksum is the application's parser's (parseOib in @bi/core).
  add constraint receipts_buyer_oib_format_check
    check (buyer_oib is null or buyer_oib ~ '^[0-9]{11}$');

-- ============================================================================
-- 2. A cancellation carries the buyer of the receipt it cancels
-- ============================================================================
--
-- A cancellation is the exact negative of a sale (migration 0001), and
-- it is sent to the tax authority with the same buyer's OIB. Checked
-- when the row is inserted: the receipt it cancels exists by then (a
-- foreign key says so) and can never change.
--
-- `is distinct from` and not `<>`: with a null on either side `<>`
-- gives unknown, which an `if` takes as false, and a cancellation with
-- a buyer of a sale without one would pass.

create or replace function app.check_receipt_cancellation_buyer() returns trigger
  language plpgsql
  security invoker
  set search_path = app, pg_catalog
as $$
declare
  v_name text;
  v_address text;
  v_oib text;
begin
  if new.cancels_receipt_id is null then
    return new;
  end if;

  select buyer_name, buyer_address, buyer_oib
    into v_name, v_address, v_oib
  from app.receipts
  where id = new.cancels_receipt_id;

  if not found then
    -- The foreign key reports a receipt that does not exist. Under RLS a
    -- receipt of another tenant is not visible here, and is refused too.
    raise exception 'Receipt % cancels a receipt that cannot be read', new.id
      using errcode = '23000', constraint = 'receipts_cancellation_buyer_check';
  end if;

  if new.buyer_name is distinct from v_name
     or new.buyer_address is distinct from v_address
     or new.buyer_oib is distinct from v_oib then
    raise exception 'Receipt % does not carry the buyer of receipt %, which it cancels',
      new.id, new.cancels_receipt_id
      using errcode = '23000', constraint = 'receipts_cancellation_buyer_check';
  end if;
  return new;
end;
$$;

create trigger receipts_cancellation_buyer_check
  before insert on app.receipts
  for each row
  execute function app.check_receipt_cancellation_buyer();
