-- Domain entities: app.transactions and app.transaction_legs.
--
-- Phase 2 commences with the core ledger entities. A Transaction is an
-- atomic, immutable, balanced record of a financial event (ADR 0002);
-- TransactionLeg is one side of that record (a debit or credit against
-- one Account, with optional party/bank/cash context and jsonb tags
-- for LOB-module integration). See docs/domain-model.md "Transaction"
-- and "TransactionLeg" for the prose model.
--
-- Carve-out from ADR 0009: Transactions and TransactionLegs are
-- immutable post-posted; they have NO is_active / deactivated_at.
-- "Reversal" — a balanced opposite-direction Transaction that points
-- back to the original — is the supported correction mechanism.
--
-- Cross-row invariants enforced by composite FKs (mirrors the
-- bank_accounts pattern from 0011):
--   - transaction_legs.(transaction_id, legal_entity_id)
--       → transactions(id, legal_entity_id)
--     enforces both "parent exists" and "leg's LE matches parent's LE"
--     in a single FK.
--   - transaction_legs.(legal_entity_id, account_id)
--       → accounts(legal_entity_id, id)
--   - transaction_legs.(legal_entity_id, party_id)
--       → parties(legal_entity_id, id) MATCH SIMPLE
--   - transaction_legs.(legal_entity_id, bank_account_id)
--       → bank_accounts(legal_entity_id, id) MATCH SIMPLE
--     (requires bank_accounts_id_legal_entity_unique from 0014)
--   - transactions.(reverses_transaction_id, legal_entity_id)
--       → transactions(id, legal_entity_id) MATCH SIMPLE
--   - transactions.(reversed_by_transaction_id, legal_entity_id)
--       → transactions(id, legal_entity_id) MATCH SIMPLE
--     enforces same-LE for reversal pairs at the DB layer.
--
-- tenant_id is denormalized onto transaction_legs (rather than inherited
-- via the parent Transaction). The cross-row "leg's tenant matches
-- parent's tenant" invariant is enforced by RLS WITH CHECK on the leg
-- table — every write through user-mode happens inside withTenantTx
-- where the GUC always matches the parent's tenant_id. Denormalization
-- payoff: standard tenant_id-leading composite indexes per CLAUDE.md;
-- the RLS clause is the same shape as every other entity (no subquery
-- against the parent).
--
-- year_of_effective_date is a STORED generated column. Backs the
-- (legal_entity_id, year_of_effective_date, transaction_number) unique
-- index that gates the per-LE-per-year sequential numbering. The
-- service-layer advisory-lock strategy that 2.2 will use is documented
-- in ADR 0016.
--
-- Balance trigger lives in this migration. First DB function and first
-- DEFERRABLE INITIALLY DEFERRED constraint trigger in the codebase. The
-- function and trigger comment blocks are deliberately substantial;
-- future triggers reference them as the canonical form. See section
-- "Balance trigger" below.

-- ============================================================================
-- app.transactions
-- ============================================================================

create table app.transactions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),
  legal_entity_id uuid not null references app.legal_entities(id),

  -- Per-LE-per-year sequential identifier. int (not bigint): 2.1 billion
  -- per LE per year is enormous headroom; a real customer issuing a
  -- million invoices per year would not exhaust the int range for two
  -- millennia. The numbering resets per year (year derived from
  -- effective_date via the generated year_of_effective_date column).
  -- Assignment strategy: 2.2 service acquires a Postgres advisory
  -- transaction lock per (legal_entity_id, year), reads MAX, increments.
  -- See ADR 0016. The unique index transactions_le_year_number_unique
  -- below is the defense-in-depth backstop.
  transaction_number int not null,

  effective_date date not null,

  -- Generated STORED column. Postgres computes the value from
  -- effective_date and forbids INSERT/UPDATE specifying it directly.
  -- Backs transactions_le_year_number_unique without requiring callers
  -- to pass year explicitly.
  year_of_effective_date int not null
    generated always as (extract(year from effective_date)::int) stored,

  posted_at timestamptz not null default now(),

  -- The currency CHECK is paired with the Currency type in @bi/core
  -- (CURRENCY_EXPONENTS in packages/core/src/values/currency.ts). Mirrors
  -- the same CHECK on legal_entities.default_currency, accounts.currency,
  -- and bank_accounts.currency. Phase 2 ships single-currency-per-
  -- Transaction; Phase 3 reintroduces leg-level currency for multi-
  -- currency support (see backlog "Multi-currency support (Phase 3)").
  -- Adding a new currency requires (per ADR 0012):
  --   1. Add the code to CURRENCY_EXPONENTS.
  --   2. New migration that drops and recreates this CHECK alongside
  --      the parallel CHECKs on legal_entities, accounts, and
  --      bank_accounts.
  currency text not null
    constraint transactions_currency_check
    check (currency in ('EUR', 'USD', 'HRK', 'GBP', 'CHF')),

  description text,

  -- The source_kind CHECK is paired with the SourceKind union and the
  -- SOURCE_KINDS const in:
  --   packages/financial/src/infrastructure/db/tables/transactions.ts
  --   packages/financial/src/domain/transaction.ts
  -- Full 10-value set ships from day one (matching the Currency
  -- precedent: declare the closed set once even though some values are
  -- not yet reachable in Phase 2).
  --
  -- Currently reachable values:
  --   'adjustment', 'opening_balance', 'system'      (ad-hoc + bootstrap)
  --   'reversal'                                     (paired with reverses_transaction_id)
  --
  -- Reserved for future entities (no Invoice/Payment yet):
  --   'invoice_issued', 'invoice_received'           (Phase 2 Invoice session)
  --   'payment_received', 'payment_sent'             (Phase 2 Payment session)
  --   'period_close'                                 (Phase 6 closing entries)
  --   'fx_revaluation'                               (Phase 3 multi-currency)
  --
  -- Adding a new value (per ADR 0012):
  --   1. Update SOURCE_KINDS / SourceKind in both TS files.
  --   2. New migration that drops and recreates this CHECK with the new
  --      value.
  --   3. Verify transactions_reversal_source_kind_consistency_check
  --      below still expresses the right invariant; it currently only
  --      gates 'reversal'.
  source_kind text not null
    constraint transactions_source_kind_check
    check (source_kind in (
      'invoice_issued', 'invoice_received',
      'payment_received', 'payment_sent',
      'adjustment', 'opening_balance', 'period_close',
      'fx_revaluation', 'reversal', 'system'
    )),

  -- Polymorphic reference to the entity that caused this Transaction.
  -- Interpretation depends on source_kind (e.g., 'invoice_issued' →
  -- Invoice.id; 'payment_received' → Payment.id). Deliberately UNFK'd:
  -- a polymorphic FK isn't possible in standard SQL, and a typed FK
  -- per kind would proliferate columns. The application layer enforces
  -- consistency at posting time. Null for opening_balance / adjustment
  -- / system / period_close / fx_revaluation kinds.
  --
  -- Future entity-scoped composite-target uniques on Invoice and
  -- Payment will eventually allow source_id to gain a same-LE invariant
  -- via composite FK; that's an Invoice/Payment-session concern. See
  -- ADR 0016.
  source_id uuid,

  -- The status CHECK is paired with TRANSACTION_STATUSES / TransactionStatus
  -- in:
  --   packages/financial/src/infrastructure/db/tables/transactions.ts
  --   packages/financial/src/domain/transaction.ts
  -- Phase 2 ships ('posted', 'reversed') only — every Transaction is
  -- posted at create-time (no draft phase). Default 'posted'.
  --
  -- Reserved for future: 'draft' lands when a real consumer needs draft
  -- semantics (mid-creation editing, batch import staging). See backlog
  -- "Transaction draft status (deferred)".
  --
  -- Adding 'draft' (per ADR 0012):
  --   1. Add 'draft' to TRANSACTION_STATUSES in tables/transactions.ts.
  --   2. New migration drops/recreates this CHECK with the new value.
  --   3. The transactions_posted_at_consistency_check below changes
  --      shape — see comment on that CHECK.
  --   4. Service layer adds the draft → posted transition; current
  --      insert path stays.
  status text not null default 'posted'
    constraint transactions_status_check
    check (status in ('posted', 'reversed')),

  -- Reversal columns. Mutually exclusive nullable self-FKs. A
  -- 'reversal' Transaction sets reverses_transaction_id pointing to the
  -- original; the original gets reversed_by_transaction_id pointing to
  -- the reversal. Updates to set reversed_by_transaction_id on the
  -- original are a controlled exception to "posted Transactions are
  -- immutable" — service layer enforces that this is the only mutable
  -- column post-posted (alongside updated_at).
  reverses_transaction_id uuid,
  reversed_by_transaction_id uuid,

  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- created_by is intentionally un-FK'd. Mirrors the periods.created_by
  -- and source_records.created_by precedents (migrations 0012 and
  -- 0013). Accepts SYSTEM_ACTOR_ID for system-originated postings
  -- (opening-balance imports, future scheduled jobs) as well as real
  -- auth.users.id values. See ADR 0010.
  created_by uuid not null,

  -- Mutual-exclusion: a Transaction is either an original (with optional
  -- reversed_by_transaction_id once superseded) or a reversal pointing
  -- to its original — never both. When the original is later reversed,
  -- only its reversed_by_transaction_id is set; the original remains
  -- the original.
  constraint transactions_reversal_mutual_exclusion_check
    check (reverses_transaction_id is null or reversed_by_transaction_id is null),

  -- Cross-field: source_kind='reversal' iff reverses_transaction_id is
  -- non-null. Forces both directions:
  --   - A 'reversal' Transaction MUST set reverses_transaction_id.
  --   - A non-'reversal' Transaction MUST NOT set reverses_transaction_id.
  -- The IFF expressed as boolean equality of the two predicates.
  constraint transactions_reversal_source_kind_consistency_check
    check ((source_kind = 'reversal') = (reverses_transaction_id is not null)),

  -- Phase 2 (no draft): every Transaction is posted, so posted_at is
  -- always set. Simplified form below; the first conjunct is redundant
  -- with transactions_status_check.
  --
  -- Planned shape when 'draft' lands:
  --   ((status = 'draft' and posted_at is null)
  --    or (status in ('posted', 'reversed') and posted_at is not null))
  -- That is the form to substitute when the draft migration ships.
  constraint transactions_posted_at_consistency_check
    check (posted_at is not null)
);

-- Composite-FK target unique on (id, legal_entity_id). Required by
-- Postgres so the parent FK on transaction_legs and the reversal
-- self-FKs below can reference (id, legal_entity_id) as a composite
-- target. id alone is the primary key (and therefore unique); this
-- index is the exact-tuple backing required for FK validity. Mirrors
-- accounts_id_legal_entity_unique (0007), parties_id_legal_entity_unique
-- (0010), bank_accounts_id_legal_entity_unique (0014), and
-- periods_id_legal_entity_unique (0012).
create unique index transactions_id_legal_entity_unique
  on app.transactions (id, legal_entity_id);

-- Composite reversal self-FKs. Both columns nullable; MATCH SIMPLE so
-- the FK is skipped when the reversal column is null while
-- legal_entity_id remains required. Enforces the same-LE invariant
-- for reversal pairs at the DB layer (the service layer also pre-
-- checks for cleaner errors; the FK is the backstop).
alter table app.transactions
  add constraint transactions_reverses_in_legal_entity_fk
    foreign key (reverses_transaction_id, legal_entity_id)
    references app.transactions(id, legal_entity_id) match simple;

alter table app.transactions
  add constraint transactions_reversed_by_in_legal_entity_fk
    foreign key (reversed_by_transaction_id, legal_entity_id)
    references app.transactions(id, legal_entity_id) match simple;

-- Per-LE-per-year sequential transaction_number uniqueness. Drives
-- the human-readable identifier "2026-001247" formatted at the
-- application layer from (year_of_effective_date, transaction_number).
-- The advisory-lock strategy in ADR 0016 prevents two posters from
-- racing for the same number; this index is the defense-in-depth
-- backstop.
create unique index transactions_le_year_number_unique
  on app.transactions (legal_entity_id, year_of_effective_date, transaction_number);

-- tenant_id-leading composite indexes per CLAUDE.md.
create index transactions_tenant_legal_entity_idx
  on app.transactions (tenant_id, legal_entity_id);
create index transactions_tenant_effective_date_idx
  on app.transactions (tenant_id, effective_date);
create index transactions_tenant_status_idx
  on app.transactions (tenant_id, status);
-- Supports "show me all transactions caused by Invoice X" queries via
-- the polymorphic source_id.
create index transactions_tenant_source_idx
  on app.transactions (tenant_id, source_kind, source_id);
-- Backs the listTransactions cursor (effective_date, id) under tenant
-- scope. effective_date is the natural ordering of an accounting
-- ledger; created_at would be more chronological-by-bookkeeping but
-- the wire-format ordering matches the business day.
create index transactions_tenant_posted_at_idx
  on app.transactions (tenant_id, posted_at);

-- RLS: standard tenant-isolation pattern. Two-argument current_setting
-- per ADR 0010 (unset GUC yields NULL, not an error).
alter table app.transactions enable row level security;

create policy tenant_isolation on app.transactions
  for all to app_user
  using (tenant_id = current_setting('app.current_tenant_id', true)::uuid)
  with check (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

grant select, insert, update on app.transactions to app_user, app_service;
-- No DELETE per ADR 0009 carve-out: posted Transactions are immutable;
-- corrections are reversal pairs.

-- ============================================================================
-- app.transaction_legs
-- ============================================================================

create table app.transaction_legs (
  id uuid primary key default gen_random_uuid(),

  -- Denormalized tenant_id. The cross-row "leg's tenant matches parent's
  -- tenant" invariant is enforced by RLS WITH CHECK on this table —
  -- writes go through withTenantTx where the GUC matches the parent's
  -- tenant_id. The composite parent FK on (transaction_id,
  -- legal_entity_id) anchors the LE invariant; tenant_id denormalization
  -- gives standard tenant_id-leading composite indexes.
  tenant_id uuid not null references app.tenants(id),

  -- Denormalized legal_entity_id. Required by every composite FK from
  -- this table (parent transaction, account, party, bank_account). The
  -- service layer derives this from the parent Transaction at insert
  -- time; the composite parent FK rejects mismatches.
  legal_entity_id uuid not null,

  transaction_id uuid not null,

  -- Ordering within the parent Transaction. Display only; line_number
  -- has no semantic meaning beyond stable presentation. Unique within
  -- (transaction_id) — see transaction_legs_transaction_line_unique
  -- below.
  line_number int not null,

  account_id uuid not null,

  -- The direction CHECK is paired with LEG_DIRECTIONS / LegDirection
  -- in:
  --   packages/financial/src/infrastructure/db/tables/transaction-legs.ts
  --   packages/financial/src/domain/transaction-leg.ts
  -- Closed set; addition is unlikely (debit/credit are the universal
  -- accounting partition). Per ADR 0012, adding a value would require
  -- updating both TS files and a migration that drops/recreates this
  -- CHECK alongside the balance trigger function (which filters on
  -- direction = 'debit' / 'credit' explicitly).
  direction text not null
    constraint transaction_legs_direction_check
    check (direction in ('debit', 'credit')),

  -- bigint minor units. Always positive; sign-via-direction. The
  -- amount_positive_check enforces this at the DB layer, alongside the
  -- application-layer Money invariant.
  amount bigint not null,

  party_id uuid,
  bank_account_id uuid,

  -- cash_register_id is nullable with NO FK. The CashRegister entity
  -- doesn't exist yet; when it lands, a future migration adds the FK.
  -- See backlog "CashRegister entity + FK from transaction_legs.
  -- cash_register_id".
  cash_register_id uuid,

  -- jsonb tags drive LOB-module queries. Module-owned namespaces (e.g.,
  -- 'coffee_shop.shop_id', 'construction.project_id') prevent collisions.
  -- The financial core is deliberately ignorant of tag semantics; LOB
  -- modules attach tags at posting time and query the ledger via tag
  -- predicates. GIN-indexed via transaction_legs_tags_gin_idx below.
  tags jsonb not null default '{}'::jsonb,

  description text,
  created_at timestamptz not null default now(),

  constraint transaction_legs_amount_positive_check
    check (amount > 0),

  constraint transaction_legs_line_number_positive_check
    check (line_number > 0),

  -- Composite parent FK. Enforces both "parent exists" and "leg's LE
  -- matches parent's LE" via transactions_id_legal_entity_unique.
  -- Immediate-mode (no DEFERRABLE) — children are inserted after the
  -- parent within the same transaction, and the balance trigger is
  -- the only deferred constraint.
  constraint transaction_legs_parent_in_legal_entity_fk
    foreign key (transaction_id, legal_entity_id)
    references app.transactions(id, legal_entity_id),

  -- Same-LE invariant for account_id. Composite target backed by
  -- accounts_id_legal_entity_unique (migration 0007).
  constraint transaction_legs_account_in_legal_entity_fk
    foreign key (legal_entity_id, account_id)
    references app.accounts(legal_entity_id, id),

  -- Same-LE invariant for party_id when set. MATCH SIMPLE so the FK
  -- is skipped when party_id IS NULL while legal_entity_id remains
  -- required. Backed by parties_id_legal_entity_unique (migration 0010).
  constraint transaction_legs_party_in_legal_entity_fk
    foreign key (legal_entity_id, party_id)
    references app.parties(legal_entity_id, id) match simple,

  -- Same-LE invariant for bank_account_id when set. Backed by
  -- bank_accounts_id_legal_entity_unique (migration 0014).
  constraint transaction_legs_bank_account_in_legal_entity_fk
    foreign key (legal_entity_id, bank_account_id)
    references app.bank_accounts(legal_entity_id, id) match simple
);

-- Line-number ordering uniqueness within a Transaction. Service layer
-- assigns line numbers sequentially starting at 1.
create unique index transaction_legs_transaction_line_unique
  on app.transaction_legs (transaction_id, line_number);

-- tenant_id-leading composite indexes per CLAUDE.md.

-- Primary read path: "all legs for this Transaction" (used by
-- findTransactionLegsByTransactionId). transaction_id+line_number
-- ordering is the natural read shape.
create index transaction_legs_tenant_transaction_idx
  on app.transaction_legs (tenant_id, transaction_id, line_number);

-- "Show me all legs posting to Account X" — used by
-- listTransactionLegsByAccount.
create index transaction_legs_tenant_le_account_idx
  on app.transaction_legs (tenant_id, legal_entity_id, account_id);

-- Partial: "all legs touching Party X". Most legs have party_id NULL
-- (e.g., bank-to-bank transfers); the partial index keeps the index
-- compact. Used by listTransactionLegsByParty.
create index transaction_legs_tenant_le_party_partial_idx
  on app.transaction_legs (tenant_id, legal_entity_id, party_id)
  where party_id is not null;

-- Partial: "all legs against BankAccount X". Same rationale.
create index transaction_legs_tenant_le_bank_account_partial_idx
  on app.transaction_legs (tenant_id, legal_entity_id, bank_account_id)
  where bank_account_id is not null;

-- GIN index for jsonb tag predicates. LOB modules query like
--   tags @> '{"coffee_shop.shop_id": "<uuid>"}'
-- which the planner satisfies via this index when selectivity is good.
create index transaction_legs_tags_gin_idx
  on app.transaction_legs using gin (tags);

-- RLS: standard tenant-isolation pattern. Denormalized tenant_id makes
-- this the same shape as every other entity (no parent-table subquery).
-- The cross-row "leg's tenant matches parent's tenant" invariant is
-- enforced by the service-layer + RLS WITH CHECK combination: the
-- service derives leg.tenant_id from the parent (under withTenantTx the
-- GUC equals parent.tenant_id), and WITH CHECK rejects any leg whose
-- tenant_id deviates from the GUC.
alter table app.transaction_legs enable row level security;

create policy tenant_isolation on app.transaction_legs
  for all to app_user
  using (tenant_id = current_setting('app.current_tenant_id', true)::uuid)
  with check (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

grant select, insert, update on app.transaction_legs to app_user, app_service;
-- No DELETE per ADR 0009 carve-out: legs are immutable inside immutable
-- parents.

-- ============================================================================
-- Balance trigger
-- ============================================================================
--
-- First DB function and first deferred constraint trigger in the
-- codebase. Future triggers should reference this block as the
-- canonical form.
--
-- Why deferred-to-commit (DEFERRABLE INITIALLY DEFERRED): a Transaction
-- with N legs is inserted via N statements. After leg 1 is inserted
-- (debit 100), the transaction is unbalanced (debit=100, credit=0). The
-- check must wait until ALL legs are present, which is at COMMIT.
--
-- Why FOR EACH ROW: CONSTRAINT TRIGGER mandates per-row firing. The
-- function aggregates across all legs of the affected Transaction —
-- so each row-level invocation reads the same post-commit state and
-- reaches the same conclusion. Over-firing is benign; the function is
-- idempotent.
--
-- Why SECURITY INVOKER (not DEFINER): the invoker is the service code
-- running through withTenantTx, which already has SELECT/INSERT/UPDATE
-- on transaction_legs via app_user grants. SECURITY DEFINER would run
-- as the function owner, bypassing RLS — undesirable for a balance
-- check that has no need for elevated privileges.
--
-- Why SET search_path = app, pg_catalog: defense against search_path
-- injection. A low-privilege schema prepended to search_path could
-- shadow our table references. Explicit search_path inside the function
-- pins resolution to the schemas we intend.
--
-- Error code: 23000 (integrity_constraint_violation). The constraint
-- name embedded via USING constraint = 'transaction_legs_balance_check'
-- so service-layer error translation can match by name. Future:
-- isTransactionUnbalancedViolation helper in the repository will
-- inspect e.code === '23000' && e.constraint_name === 'transaction_legs_balance_check'.

create or replace function app.check_transaction_balance() returns trigger
  language plpgsql
  security invoker
  set search_path = app, pg_catalog
as $$
declare
  v_total_debit bigint;
  v_total_credit bigint;
  v_tx_id uuid := coalesce(new.transaction_id, old.transaction_id);
begin
  select
    coalesce(sum(amount) filter (where direction = 'debit'), 0),
    coalesce(sum(amount) filter (where direction = 'credit'), 0)
  into v_total_debit, v_total_credit
  from app.transaction_legs
  where transaction_id = v_tx_id;

  if v_total_debit <> v_total_credit then
    raise exception 'Transaction % unbalanced: debit=%, credit=%',
      v_tx_id, v_total_debit, v_total_credit
      using errcode = '23000',
            constraint = 'transaction_legs_balance_check';
  end if;
  return null;
end;
$$;

create constraint trigger transaction_legs_balance_check
  after insert or update or delete on app.transaction_legs
  deferrable initially deferred
  for each row
  execute function app.check_transaction_balance();
