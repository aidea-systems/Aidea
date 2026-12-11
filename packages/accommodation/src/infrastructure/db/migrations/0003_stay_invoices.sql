-- Paying a bill: which receipt of the till a bill of a stay became.
-- See docs/modules/accommodation.md, "Paying a bill" and
-- "StayInvoice", and ADR 0025, "Paying at departure".
--
-- Accommodation issues no invoice. The till does (ADR 0025, decision
-- 1); this module keeps the record that it did, and for which bill.
--
-- Foreign keys point to app.receipts (till) and app.accounts
-- (financial), modules that accommodation declares as dependencies.

-- ============================================================================
-- app.accommodation_bill_settings: where the tourist tax is owed to
-- ============================================================================

-- A liability account of the venue's own legal entity: the tax is
-- collected for the tourist board and is not the hotel's money. That
-- it is a liability account is checked when the settings are written
-- and again by the till at every invoice; the database holds that it
-- is an account of the right company. Optional: a bill with tourist
-- tax on it cannot be invoiced without it, and one without can.
alter table app.accommodation_bill_settings
  add column tourist_tax_account_id uuid,
  add constraint accommodation_bill_settings_tourist_tax_account_fk
    foreign key (tourist_tax_account_id, legal_entity_id)
    references app.accounts(id, legal_entity_id);

-- ============================================================================
-- app.stay_invoices
-- ============================================================================
--
-- Written once, when a bill is paid, in the transaction that issues the
-- receipt. Never changed or deleted. (Cancelling an invoice is a later
-- step; its migration will say how a cancelled one stops counting.)

create table app.stay_invoices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  business_unit_id uuid not null,
  reservation_id uuid not null,

  -- Which of the stay's bills: 1 is A, 2 is B.
  bill smallint not null
    constraint stay_invoices_bill_check
    check (bill in (1, 2)),

  -- The receipt of the till. It names this row as the document it was
  -- issued for (receipts.source_module = 'accommodation', source_id).
  receipt_id uuid not null
    constraint stay_invoices_receipt_fk
    references app.receipts(id),

  -- Copied from the receipt when it was issued, so that a bill can show
  -- its invoice without asking the till. A receipt never changes, so
  -- neither do these. The number is as printed: 1234/POSL1/2.
  receipt_number text not null,
  issued_at timestamptz not null,
  total_amount bigint not null,
  currency text not null
    constraint stay_invoices_currency_check
    check (currency in ('EUR', 'USD', 'HRK', 'GBP', 'CHF')),

  -- Paired with PaymentMethod in @bi/till-api and the CHECK
  -- receipts_payment_method_check of the till: a method added there is
  -- added here in a new migration.
  payment_method text not null
    constraint stay_invoices_payment_method_check
    check (payment_method in ('cash', 'card')),

  -- The id the client gave the request that paid the bill, so that the
  -- same request sent again pays nothing twice.
  client_request_id uuid not null,

  -- The signed-in user. Who issued the invoice in the eyes of the tax
  -- authority is the staff member on the receipt.
  created_by uuid not null,
  created_at timestamptz not null default now(),

  constraint stay_invoices_total_positive_check
    check (total_amount > 0),

  constraint stay_invoices_reservation_in_business_unit_fk
    foreign key (reservation_id, business_unit_id)
    references app.room_reservations(id, business_unit_id)
);

-- A bill of a stay is invoiced once.
create unique index stay_invoices_reservation_bill_unique
  on app.stay_invoices (reservation_id, bill);

-- A receipt is the invoice of one bill.
create unique index stay_invoices_receipt_unique
  on app.stay_invoices (receipt_id);

-- A request is written once.
create unique index stay_invoices_unit_request_unique
  on app.stay_invoices (tenant_id, business_unit_id, client_request_id);

create index stay_invoices_tenant_reservation_idx
  on app.stay_invoices (tenant_id, reservation_id);

alter table app.stay_invoices enable row level security;

create policy tenant_isolation on app.stay_invoices
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert on app.stay_invoices to app_user, app_service;
