-- Domain entities of the till module: app.till_settings,
-- app.till_registers, app.till_register_years, app.receipts,
-- app.receipt_lines and app.receipt_taxes.
--
-- Ringing up articles for a business unit and issuing receipts. The
-- prose model is docs/modules/till.md; the rules behind it, with the
-- articles of law they follow, are ADR 0022.
--
-- First migration of the till module, recorded in its own journal
-- table, app.__drizzle_migrations_till. It runs after the financial,
-- org and catalog modules' migrations because `till` declares all three
-- as dependencies (ADR 0018), and it references their tables:
-- app.accounts, app.cash_registers, app.tax_classes and app.transactions
-- (financial), app.business_units and app.staff_members (org),
-- app.articles (catalog). Foreign keys in that direction are allowed;
-- none of those modules may reference these tables.

-- ============================================================================
-- app.till_settings
-- ============================================================================
--
-- Where a business unit's sales go in the ledger. One row per business
-- unit; without it the unit cannot sell.

create table app.till_settings (
  -- The row is identified by its business unit: there is exactly one per
  -- unit and nothing refers to it any other way. That is why this table
  -- has no generated `id`, unlike the other entity tables.
  business_unit_id uuid primary key,

  tenant_id uuid not null references app.tenants(id),

  -- The business unit's legal entity, denormalized. No caller sends it:
  -- the service copies it from the business unit. It exists so that the
  -- composite FKs below can require every account to belong to the same
  -- company as the venue.
  legal_entity_id uuid not null,

  -- The net amount of every sale is credited here.
  revenue_account_id uuid not null,
  -- VAT inside the prices is credited here.
  vat_account_id uuid not null,
  -- Consumption tax (porez na potrošnju) inside the prices is credited here.
  consumption_tax_account_id uuid not null,
  -- A sale paid by card is debited here: money the card acquirer owes.
  card_receivables_account_id uuid not null,

  -- No is_active / deactivated_at: the row has no lifecycle. It is
  -- written once and edited; an edit decides where sales go from then
  -- on. Whether the unit can sell at all is the module switch.

  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- "Business unit exists" and "legal_entity_id is that unit's legal
  -- entity" in one FK, via business_units_id_legal_entity_unique (org
  -- migration 0000).
  constraint till_settings_business_unit_in_legal_entity_fk
    foreign key (business_unit_id, legal_entity_id)
    references app.business_units(id, legal_entity_id),

  -- Each account belongs to the unit's legal entity, via
  -- accounts_id_legal_entity_unique (financial migration 0007). Whether
  -- an account is active, postable and of the right type is checked by
  -- the service when it is set, and by the ledger at every posting.
  constraint till_settings_revenue_account_in_legal_entity_fk
    foreign key (revenue_account_id, legal_entity_id)
    references app.accounts(id, legal_entity_id),
  constraint till_settings_vat_account_in_legal_entity_fk
    foreign key (vat_account_id, legal_entity_id)
    references app.accounts(id, legal_entity_id),
  constraint till_settings_consumption_tax_account_in_legal_entity_fk
    foreign key (consumption_tax_account_id, legal_entity_id)
    references app.accounts(id, legal_entity_id),
  constraint till_settings_card_receivables_account_in_legal_entity_fk
    foreign key (card_receivables_account_id, legal_entity_id)
    references app.accounts(id, legal_entity_id)
);

-- "The till settings of this tenant", and the tenant-leading index
-- CLAUDE.md asks for next to the single-column primary key.
create index till_settings_tenant_unit_idx
  on app.till_settings (tenant_id, business_unit_id);

alter table app.till_settings enable row level security;

create policy tenant_isolation on app.till_settings
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.till_settings to app_user, app_service;
-- No DELETE: the row is edited, never removed.

-- ============================================================================
-- app.till_registers
-- ============================================================================
--
-- Says that a business unit sells from a cash register. The register
-- itself (app.cash_registers, financial) carries the fiscal identity:
-- its code and its premises' code are the second and third part of a
-- receipt number.

create table app.till_registers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- Immutable after creation at the application layer, all three.
  business_unit_id uuid not null,
  -- The business unit's legal entity, denormalized for the two FKs below.
  legal_entity_id uuid not null,
  cash_register_id uuid not null,

  is_active boolean not null default true,
  deactivated_at timestamptz,

  -- Hosts lifecycle_history (ADR 0013); otherwise free for callers.
  metadata jsonb not null default '{}'::jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- is_active and deactivated_at move together (ADR 0009).
  constraint till_registers_deactivation_consistency_check
    check (is_active = (deactivated_at is null)),

  constraint till_registers_business_unit_in_legal_entity_fk
    foreign key (business_unit_id, legal_entity_id)
    references app.business_units(id, legal_entity_id),

  -- The register belongs to the same legal entity as the business unit,
  -- via cash_registers_id_legal_entity_unique (financial migration 0018).
  constraint till_registers_cash_register_in_legal_entity_fk
    foreign key (cash_register_id, legal_entity_id)
    references app.cash_registers(id, legal_entity_id)
);

-- A cash register serves one business unit, counting deactivated
-- attachments: its receipts carry its code, so moving it to another
-- venue is a new register in the financial core.
create unique index till_registers_cash_register_unique
  on app.till_registers (tenant_id, cash_register_id);

-- Composite-FK target for receipts: a receipt's business unit and cash
-- register are those of its till register.
create unique index till_registers_id_unit_cash_register_unique
  on app.till_registers (id, business_unit_id, cash_register_id);

-- "The registers of this business unit".
create index till_registers_tenant_unit_idx
  on app.till_registers (tenant_id, business_unit_id);

alter table app.till_registers enable row level security;

create policy tenant_isolation on app.till_registers
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.till_registers to app_user, app_service;
-- No DELETE per ADR 0009: an attachment is deactivated, never deleted.

-- ============================================================================
-- app.till_register_years
-- ============================================================================
--
-- The first receipt number of a register in a calendar year, when it is
-- not 1 (ADR 0022, decision 2: a venue that changes tills during a year
-- continues its sequence). A year without a row starts at 1.

create table app.till_register_years (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  till_register_id uuid not null
    constraint till_register_years_till_register_fk
    references app.till_registers(id),

  -- The calendar year of a receipt's issue time in the venue's time zone.
  number_year integer not null,

  -- The upper limit is paired with RECEIPT_FIRST_NUMBER_MAX in
  --   packages/till/src/domain/till-register.ts
  -- Changing it (per ADR 0012) means updating that constant and a new
  -- migration that drops and recreates this CHECK. It leaves more than
  -- a billion numbers of room in the integer column `receipts.number`.
  first_number integer not null,

  -- No is_active: the row is a setting, edited while the register has
  -- issued nothing in that year and meaningless afterwards.

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint till_register_years_number_year_check
    check (number_year between 2000 and 9999),

  constraint till_register_years_first_number_check
    check (first_number between 1 and 1000000000)
);

create unique index till_register_years_register_year_unique
  on app.till_register_years (tenant_id, till_register_id, number_year);

alter table app.till_register_years enable row level security;

create policy tenant_isolation on app.till_register_years
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.till_register_years to app_user, app_service;
-- No DELETE: setting the number back to 1 is an edit.

-- ============================================================================
-- app.receipts
-- ============================================================================
--
-- One sale. Issued once and never edited: the application roles may
-- insert a receipt and afterwards change only its fiscal record (see the
-- grants below). A mistake is corrected by cancelling the receipt with a
-- receipt of its own, which is not built yet.

create table app.receipts (
  -- The service asks the database for this id before the insert
  -- (`select gen_random_uuid()`), because the ledger entry is posted
  -- first and must name the receipt as its cause. The default stays for
  -- the convention and for hand-written inserts.
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  business_unit_id uuid not null,
  legal_entity_id uuid not null,

  -- Where it was issued. The composite FK below ties all three together.
  till_register_id uuid not null,
  cash_register_id uuid not null,

  -- Copied from the financial core at issue: the second and third part
  -- of the receipt number as printed, `number/premises_code/register_code`.
  -- The format CHECKs mirror parseBusinessPremisesCode and
  -- parseCashRegisterCode in packages/core/src/values/ and the CHECKs on
  -- app.business_premises and app.cash_registers (financial migration
  -- 0018). A change to either format recreates all of them (ADR 0012).
  premises_code text not null,
  register_code text not null,

  -- The calendar year of issued_at in the unit's time zone, and the
  -- numeric part of the receipt number. Numbers of one register in one
  -- year have no gaps: the service takes the next one under a lock
  -- inside the transaction that stores the receipt.
  number_year integer not null,
  number integer not null,

  -- The real moment of issue, from the server's clock (the law requires
  -- it on the receipt), and the business unit's business day that
  -- moment falls in (ours, for the owner's reports and the ledger).
  issued_at timestamptz not null,
  business_date date not null,

  -- Who rang it up. Name and OIB are copied at issue: the name is the
  -- operator's mark on the receipt, the OIB goes to the tax authority.
  staff_member_id uuid not null
    constraint receipts_staff_member_fk
    references app.staff_members(id),
  operator_name text not null,
  operator_oib text not null,

  -- The CHECK is paired with PAYMENT_METHODS in
  --   packages/till/src/domain/receipt.ts
  -- Adding a method (per ADR 0012) means updating that constant and a
  -- new migration that drops and recreates receipts_payment_method_check.
  payment_method text not null
    constraint receipts_payment_method_check
    check (payment_method in ('cash', 'card')),

  -- The currency CHECK is paired with CURRENCY_EXPONENTS in
  --   packages/core/src/values/currency.ts
  -- and mirrors the CHECKs in the financial and catalog modules. Adding
  -- a currency recreates all of them (ADR 0012).
  currency text not null
    constraint receipts_currency_check
    check (currency in ('EUR', 'USD', 'HRK', 'GBP', 'CHF')),

  -- Integer minor units of `currency`. `total` is what the guest pays,
  -- tax included; the other three are its parts.
  total bigint not null,
  total_net bigint not null,
  total_vat bigint not null,
  total_consumption_tax bigint not null,

  -- An id the client makes up for each sale it sends, so that a request
  -- repeated after a dropped connection yields the same receipt and not
  -- a second one (ADR 0022, decision 7).
  client_request_id uuid not null,

  -- The ledger entry. NOT NULL: a receipt without one does not exist.
  transaction_id uuid not null,

  -- The fiscal record: what fiscalization has done with the receipt.
  -- These are the only columns that change after the insert.
  --
  -- The status CHECK is paired with FISCAL_STATUSES and the mode CHECK
  -- with FISCAL_MODES, both in packages/till/src/domain/receipt.ts.
  -- `fiscal_mode` is the mode of the fiscalization the receipt was
  -- issued under, and after fiscalization the mode that produced its
  -- JIR. 'simulated' means: no tax authority has seen this receipt, and
  -- whatever shows or prints it must say »OVO NIJE FISKALIZIRANI RAČUN«.
  fiscal_status text not null default 'pending'
    constraint receipts_fiscal_status_check
    check (fiscal_status in ('pending', 'fiscalized')),
  fiscal_mode text not null
    constraint receipts_fiscal_mode_check
    check (fiscal_mode in ('simulated')),
  -- Zaštitni kod izdavatelja: 32 hexadecimal characters.
  zki text,
  -- Jedinstveni identifikator računa: a UUID given by the tax authority.
  jir text,
  fiscalized_at timestamptz,
  fiscal_attempts integer not null default 0,
  -- What the last failed attempt said: { kind, code, message, at }.
  fiscal_last_error jsonb,

  created_at timestamptz not null default now(),

  constraint receipts_number_year_check
    check (number_year between 2000 and 9999),

  -- Never 0 (the tax authority refuses it), never negative.
  constraint receipts_number_check
    check (number >= 1),

  constraint receipts_premises_code_format_check
    check (premises_code ~ '^[0-9a-zA-Z]{1,20}$'),

  constraint receipts_register_code_format_check
    check (register_code ~ '^[1-9][0-9]{0,19}$'),

  constraint receipts_operator_name_check
    check (char_length(operator_name) between 1 and 120),

  -- Eleven digits. The checksum is the application's (parseOib).
  constraint receipts_operator_oib_format_check
    check (operator_oib ~ '^[0-9]{11}$'),

  -- A receipt for nothing is not issued. Cancelling a receipt will need
  -- negative totals; that migration revisits this CHECK.
  constraint receipts_total_positive_check
    check (total > 0),

  constraint receipts_totals_add_up_check
    check (total = total_net + total_vat + total_consumption_tax),

  constraint receipts_zki_format_check
    check (zki is null or zki ~ '^[0-9a-f]{32}$'),

  constraint receipts_jir_format_check
    check (
      jir is null
      or jir ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    ),

  constraint receipts_fiscal_attempts_check
    check (fiscal_attempts >= 0),

  -- A fiscalized receipt has its JIR, its ZKI and the moment it got
  -- them; a pending one has no JIR and no such moment (it may already
  -- have a ZKI from an attempt that did not get through).
  constraint receipts_fiscal_consistency_check
    check (
      (
        fiscal_status = 'fiscalized'
        and jir is not null
        and zki is not null
        and fiscalized_at is not null
      )
      or (
        fiscal_status = 'pending'
        and jir is null
        and fiscalized_at is null
      )
    ),

  constraint receipts_business_unit_in_legal_entity_fk
    foreign key (business_unit_id, legal_entity_id)
    references app.business_units(id, legal_entity_id),

  -- The till register exists, belongs to this business unit, and is the
  -- attachment of this cash register, via
  -- till_registers_id_unit_cash_register_unique.
  constraint receipts_till_register_fk
    foreign key (till_register_id, business_unit_id, cash_register_id)
    references app.till_registers(id, business_unit_id, cash_register_id),

  -- The ledger entry exists and belongs to the receipt's legal entity,
  -- via transactions_id_legal_entity_unique (financial migration 0015).
  constraint receipts_transaction_in_legal_entity_fk
    foreign key (transaction_id, legal_entity_id)
    references app.transactions(id, legal_entity_id)
);

-- One number per register and year. The service's lock makes the
-- sequence gapless; this index makes a duplicate impossible whatever
-- the service does.
create unique index receipts_register_year_number_unique
  on app.receipts (tenant_id, cash_register_id, number_year, number);

-- The same request sent twice yields one receipt. Also what stops two
-- copies of one request that race each other.
create unique index receipts_unit_client_request_unique
  on app.receipts (tenant_id, business_unit_id, client_request_id);

-- A ledger entry belongs to one receipt.
create unique index receipts_transaction_unique
  on app.receipts (tenant_id, transaction_id);

-- The listing: a unit's receipts by issue time, newest first.
create index receipts_tenant_unit_issued_idx
  on app.receipts (tenant_id, business_unit_id, issued_at desc, id desc);

-- "The receipts of this business day".
create index receipts_tenant_unit_business_date_idx
  on app.receipts (tenant_id, business_unit_id, business_date);

-- What still has to be sent to the tax authority. Partial: almost every
-- receipt is fiscalized within a second of being issued.
create index receipts_tenant_pending_idx
  on app.receipts (tenant_id, issued_at)
  where fiscal_status = 'pending';

alter table app.receipts enable row level security;

create policy tenant_isolation on app.receipts
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- Immutable but for the fiscal record: SELECT and INSERT on the table,
-- UPDATE on the fiscal columns only. An UPDATE that names any other
-- column is refused by the database for both application roles. No
-- DELETE.
grant select, insert on app.receipts to app_user, app_service;
grant update (
  fiscal_status,
  fiscal_mode,
  zki,
  jir,
  fiscalized_at,
  fiscal_attempts,
  fiscal_last_error
) on app.receipts to app_user, app_service;

-- ============================================================================
-- app.receipt_lines
-- ============================================================================
--
-- What was sold on a receipt. Everything a line needs to be read years
-- later is copied onto it: the article's name, its group's name, the
-- price and the tax rates of that day.

create table app.receipt_lines (
  id uuid primary key default gen_random_uuid(),

  -- Denormalized from the receipt, like transaction_legs.tenant_id: RLS
  -- filters on it directly. That a line's tenant is its receipt's is
  -- held by RLS WITH CHECK and by the one service that writes lines.
  tenant_id uuid not null references app.tenants(id),

  receipt_id uuid not null
    constraint receipt_lines_receipt_fk
    references app.receipts(id),

  -- Position on the receipt, from 1.
  line_number integer not null,

  -- Plain FKs: they say the article and the tax class existed. What
  -- they looked like on the day is in the copied columns below.
  article_id uuid not null
    constraint receipt_lines_article_fk
    references app.articles(id),
  article_name text not null,
  -- Nullable: a line need not come from a grouped article forever.
  article_group_name text,

  -- A whole number of pieces. The limit is paired with
  -- RECEIPT_LINE_QUANTITY_MAX in packages/till/src/domain/receipt.ts
  quantity integer not null,

  -- For one piece, tax included; and the line's total. Integer minor
  -- units of the receipt's currency.
  unit_price bigint not null,
  line_total bigint not null,

  tax_class_id uuid not null
    constraint receipt_lines_tax_class_fk
    references app.tax_classes(id),
  -- Basis points (ADR 0020), copied from the tax class at issue. The
  -- range is paired with BASIS_POINTS_MAX in
  --   packages/core/src/values/basis-points.ts
  vat_rate_bp integer not null,
  consumption_tax_rate_bp integer not null,

  created_at timestamptz not null default now(),

  constraint receipt_lines_line_number_check
    check (line_number >= 1),

  constraint receipt_lines_quantity_check
    check (quantity between 1 and 9999),

  constraint receipt_lines_unit_price_not_negative_check
    check (unit_price >= 0),

  constraint receipt_lines_line_total_check
    check (line_total = unit_price * quantity),

  constraint receipt_lines_article_name_check
    check (char_length(article_name) between 1 and 120),

  constraint receipt_lines_vat_rate_bp_check
    check (vat_rate_bp between 0 and 10000),

  constraint receipt_lines_consumption_tax_rate_bp_check
    check (consumption_tax_rate_bp between 0 and 10000)
);

-- One line per position. Also serves "the lines of this receipt".
create unique index receipt_lines_receipt_line_number_unique
  on app.receipt_lines (tenant_id, receipt_id, line_number);

alter table app.receipt_lines enable row level security;

create policy tenant_isolation on app.receipt_lines
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- Written with the receipt and never again: no UPDATE, no DELETE.
grant select, insert on app.receipt_lines to app_user, app_service;

-- ============================================================================
-- app.receipt_taxes
-- ============================================================================
--
-- The tax breakdown of a receipt: one row per combination of VAT rate
-- and consumption tax rate that occurs on it (ADR 0022, decision 3).
-- Each row's gross amount was split once with splitTaxInclusive.

create table app.receipt_taxes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  receipt_id uuid not null
    constraint receipt_taxes_receipt_fk
    references app.receipts(id),

  vat_rate_bp integer not null,
  consumption_tax_rate_bp integer not null,

  -- Integer minor units of the receipt's currency.
  gross bigint not null,
  net bigint not null,
  vat bigint not null,
  consumption_tax bigint not null,

  created_at timestamptz not null default now(),

  constraint receipt_taxes_vat_rate_bp_check
    check (vat_rate_bp between 0 and 10000),

  constraint receipt_taxes_consumption_tax_rate_bp_check
    check (consumption_tax_rate_bp between 0 and 10000),

  constraint receipt_taxes_parts_add_up_check
    check (gross = net + vat + consumption_tax)
);

-- One row per pair of rates on a receipt. Also serves "the tax lines of
-- this receipt".
create unique index receipt_taxes_receipt_rates_unique
  on app.receipt_taxes (tenant_id, receipt_id, vat_rate_bp, consumption_tax_rate_bp);

alter table app.receipt_taxes enable row level security;

create policy tenant_isolation on app.receipt_taxes
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- Written with the receipt and never again: no UPDATE, no DELETE.
grant select, insert on app.receipt_taxes to app_user, app_service;
