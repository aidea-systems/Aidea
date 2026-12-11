-- Accommodation, migration 0004: cancelling an invoice.
--
-- Rules: docs/modules/accommodation.md, "StayInvoice" and "Cancelling
-- an invoice"; docs/adr/0025-accommodation-guest-bill.md, "Cancelling
-- an invoice (2026-12-11)".
--
-- An invoice of a stay is a receipt of the till, and the till cancels
-- it with a second receipt. What this migration adds is accommodation's
-- own record of that: the invoice's row says that it was cancelled,
-- when, by whom, why, and by which receipt. From then on the bill it
-- paid has no standing invoice, and can be corrected and paid again.
--
-- The row is marked, not answered by a second row: it is a record
-- beside the fiscal document, not the document. That keeps "a bill has
-- at most one standing invoice" a plain unique index (ADR 0025, "The
-- invoice's own row is marked").

-- ============================================================================
-- 1. The cancellation's columns
-- ============================================================================

alter table app.stay_invoices
  add column cancelled_at timestamptz,
  -- The signed-in user. Who cancelled in the eyes of the tax authority
  -- is the staff member on the cancellation receipt.
  add column cancelled_by uuid,
  -- 1 to 500 characters, trimmed: the till's own bound for the reason of
  -- a cancellation (receipts_cancellation_reason_check in the till's
  -- migration 0001), because the same text goes onto its receipt.
  -- Paired with INVOICE_CANCELLATION_REASON_MAX_LENGTH in
  -- packages/accommodation/src/domain/stay-invoice.ts: change both, in
  -- a new migration, and never past the till's.
  add column cancellation_reason text
    constraint stay_invoices_cancellation_reason_check
    check (
      cancellation_reason is null
      or (
        cancellation_reason = btrim(cancellation_reason)
        and char_length(cancellation_reason) between 1 and 500
      )
    ),
  -- The till's receipt that takes the invoice back, and its number as
  -- printed, copied like the invoice's own.
  add column cancellation_receipt_id uuid
    constraint stay_invoices_cancellation_receipt_fk
    references app.receipts(id),
  add column cancellation_receipt_number text,
  -- The id the client gave the request that cancelled, so that the same
  -- request sent again cancels nothing twice.
  add column cancellation_client_request_id uuid,

  -- All of them or none.
  add constraint stay_invoices_cancellation_consistency_check
    check (
      (
        cancelled_at is null
        and cancelled_by is null
        and cancellation_reason is null
        and cancellation_receipt_id is null
        and cancellation_receipt_number is null
        and cancellation_client_request_id is null
      )
      or (
        cancelled_at is not null
        and cancelled_by is not null
        and cancellation_reason is not null
        and cancellation_receipt_id is not null
        and cancellation_receipt_number is not null
        and cancellation_client_request_id is not null
      )
    ),
  -- A receipt does not cancel itself.
  add constraint stay_invoices_cancellation_receipt_distinct_check
    check (cancellation_receipt_id is null or cancellation_receipt_id <> receipt_id);

-- A receipt cancels one invoice.
create unique index stay_invoices_cancellation_receipt_unique
  on app.stay_invoices (cancellation_receipt_id)
  where cancellation_receipt_id is not null;

-- ============================================================================
-- 2. One standing invoice per bill
-- ============================================================================
--
-- Until now a bill had one invoice, ever. Now it has at most one that
-- stands; cancelled ones stay beside it.

drop index app.stay_invoices_reservation_bill_unique;

create unique index stay_invoices_one_standing_per_bill
  on app.stay_invoices (reservation_id, bill)
  where cancelled_at is null;

-- ============================================================================
-- 3. Who may write what
-- ============================================================================
--
-- Rows are still only inserted and read, with one exception: the six
-- columns of the cancellation. Nothing else of an invoice can be
-- changed, and nothing deleted.

grant update (
  cancelled_at,
  cancelled_by,
  cancellation_reason,
  cancellation_receipt_id,
  cancellation_receipt_number,
  cancellation_client_request_id
) on app.stay_invoices to app_user, app_service;

-- ============================================================================
-- 4. An invoice is cancelled once, by the till's cancellation of its receipt
-- ============================================================================
--
-- The grant above lets the cancellation be written; this makes sure it
-- is written once and names the right receipt:
--
--   - a cancelled invoice does not change again, for anyone;
--   - an update is a cancellation and nothing else (it cannot leave the
--     row as it was, standing);
--   - the receipt named is the till's cancellation of this invoice's
--     own receipt.
--
-- The last reads the till's table. Accommodation depends on the till
-- and already points a foreign key at app.receipts; a foreign key
-- cannot say "the receipt that cancels that receipt", so a trigger
-- does. The row is read under the caller's RLS: a receipt the caller
-- cannot see is no receipt.
--
-- A plain BEFORE UPDATE row trigger, not a deferred one: the till
-- writes its cancellation before accommodation marks the invoice, in
-- the same transaction, so everything it looks at is there.
-- SECURITY INVOKER and a pinned search_path, as in the other trigger
-- functions (see packages/financial, migration 0015, for the reasons).

create or replace function app.check_stay_invoice_cancellation() returns trigger
  language plpgsql
  security invoker
  set search_path = app, pg_catalog
as $$
begin
  if old.cancelled_at is not null then
    raise exception 'Stay invoice % is cancelled and cannot be changed', old.id
      using errcode = '23000', constraint = 'stay_invoices_cancelled_immutable';
  end if;
  if new.cancelled_at is null then
    raise exception 'Stay invoice % can only be changed by cancelling it', old.id
      using errcode = '23000', constraint = 'stay_invoices_cancelled_immutable';
  end if;
  if not exists (
    select 1
    from app.receipts r
    where r.id = new.cancellation_receipt_id
      and r.tenant_id = new.tenant_id
      and r.kind = 'cancellation'
      and r.cancels_receipt_id = new.receipt_id
  ) then
    raise exception 'Receipt % is not the cancellation of the receipt of stay invoice %',
      new.cancellation_receipt_id, old.id
      using errcode = '23000', constraint = 'stay_invoices_cancellation_receipt_check';
  end if;
  return new;
end;
$$;

create trigger stay_invoices_cancellation_check
  before update on app.stay_invoices
  for each row
  execute function app.check_stay_invoice_cancellation();
