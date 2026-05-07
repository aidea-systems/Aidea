-- Domain entity: app.periods.
--
-- A named accounting period (month, quarter, year) per LegalEntity, with
-- a strictly monotonic status lifecycle: open -> closed -> locked. Period
-- gates Transaction posting (Phase 2): a Transaction whose effective_date
-- falls in a non-open Period requires authorization to post. Domain prose
-- in docs/domain-model.md "Period"; status-vs-is_active rationale in
-- ADR 0015.
--
-- Carve-out from ADR 0009: Period has NO is_active / deactivated_at
-- columns. The status enum is the lifecycle representation. Lifecycle
-- audit trail lives in metadata.status_history (parallel to
-- metadata.lifecycle_history on entities that follow ADR 0009).
--
-- Same-kind period overlap is forbidden via an EXCLUDE USING gist
-- constraint (requires btree_gist; see scripts/bootstrap-extensions.sql).
-- Different-kind periods overlap by design (a year contains its quarters
-- and months).
--
-- Cross-row close-order constraint (cannot close a parent while contained
-- finer-kind periods are still open) is enforced at the service layer
-- only in 1.5; a DB trigger is on the backlog.
--
-- closing_transactions (the array of period-close Transaction IDs) is
-- intentionally NOT in this migration; it lands in Phase 6 alongside the
-- closing-entries operation. See backlog.

-- -----------------------------------------------------------------------------
-- app.periods
-- -----------------------------------------------------------------------------

create table app.periods (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),
  legal_entity_id uuid not null references app.legal_entities(id),
  -- The period_kind CHECK is paired with the PeriodKind union and the
  -- PERIOD_KINDS const in:
  --   packages/financial/src/infrastructure/db/tables/periods.ts
  --   packages/financial/src/domain/period.ts
  -- Adding a new period_kind requires:
  --   1. Update PERIOD_KINDS / PeriodKind in both TS files (single source
  --      of truth lives in tables/periods.ts; domain/period.ts re-exports).
  --   2. New migration that drops and recreates this CHECK with the new
  --      value.
  --   3. Update comparePeriodKindSpecificity in domain/period.ts to position
  --      the new kind in the most-specific-wins ordering.
  --   4. Re-run the close-order tests — a new specificity slot may change
  --      the findContainedFinerOpenPeriods semantics.
  -- All must land in the same change set. See ADR 0012.
  period_kind text not null
    constraint periods_kind_check
    check (period_kind in ('month', 'quarter', 'year')),
  start_date date not null,
  end_date date not null,
  -- The status CHECK is paired with the PeriodStatus union and the
  -- PERIOD_STATUSES const in:
  --   packages/financial/src/infrastructure/db/tables/periods.ts
  --   packages/financial/src/domain/period.ts
  -- Adding a new status requires:
  --   1. Update PERIOD_STATUSES / PeriodStatus in both TS files.
  --   2. New migration that drops and recreates this CHECK with the new
  --      value alongside the consistency CHECKs below — those name the
  --      specific allowed-status sets and must be re-derived if the set
  --      grows.
  --   3. Update the service-layer state machine (close-period.ts,
  --      lock-period.ts) and domain transitions.
  -- See ADR 0012.
  status text not null default 'open'
    constraint periods_status_check
    check (status in ('open', 'closed', 'locked')),
  closed_at timestamptz,
  closed_by uuid,
  locked_at timestamptz,
  locked_by uuid,
  notes text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- created_by is intentionally un-FK'd. It accepts SYSTEM_ACTOR_ID
  -- (the sentinel UUID '00000000-0000-0000-0000-000000000001') for
  -- system-originated period creation (seed, future scheduled-close
  -- jobs), as well as real auth.users.id values for user-initiated
  -- creation. SYSTEM_ACTOR_ID does not exist in auth.users, so a strict
  -- FK would reject it. Period is the first entity in this codebase to
  -- introduce the created_by pattern; future entities adopting the same
  -- audit shape should reference this rationale.
  -- See ADR 0010 (SYSTEM_ACTOR_ID) and ADR 0015 (Period audit columns).
  created_by uuid not null,

  constraint periods_date_order_check
    check (start_date <= end_date),

  -- Defense-in-depth for the status state machine. The service layer
  -- enforces these same constraints when transitioning status; the
  -- CHECKs catch any bypass path (raw SQL, future adapters that
  -- misuse the repository, schema drift). closed_at and closed_by are
  -- populated together when status leaves 'open'; locked rows pass
  -- through closed and so also have these populated.
  constraint periods_closed_consistency_check
    check (
      (status = 'open' and closed_at is null and closed_by is null)
      or (status in ('closed', 'locked') and closed_at is not null and closed_by is not null)
    ),

  -- locked_at and locked_by are populated only when status reaches
  -- 'locked'.
  constraint periods_locked_consistency_check
    check (
      (status in ('open', 'closed') and locked_at is null and locked_by is null)
      or (status = 'locked' and locked_at is not null and locked_by is not null)
    )
);

-- -----------------------------------------------------------------------------
-- Uniques, exclusion, and indexes.
-- -----------------------------------------------------------------------------

-- Composite unique to enable future Transaction composite-FK targets
-- (Phase 2): (period_id, legal_entity_id) -> periods(id, legal_entity_id)
-- will preserve the same-LegalEntity invariant for posted Transactions
-- referencing a Period. Mirrors accounts_id_legal_entity_unique
-- (migration 0007) and parties_id_legal_entity_unique (migration 0010).
create unique index periods_id_legal_entity_unique
  on app.periods (id, legal_entity_id);

-- Same-kind periods cannot overlap within a (tenant, legal_entity).
-- Different-kind periods can (a year contains its quarters and months).
-- Requires btree_gist for the = operator on tenant_id, legal_entity_id,
-- and period_kind alongside the daterange overlap operator. Inclusive
-- [start, end] daterange — end_date is the last day in the period.
alter table app.periods
  add constraint periods_no_same_kind_overlap
  exclude using gist (
    tenant_id with =,
    legal_entity_id with =,
    period_kind with =,
    daterange(start_date, end_date, '[]') with &&
  );

-- Composite indexes leading with tenant_id per CLAUDE.md.
create index periods_tenant_legal_entity_idx
  on app.periods (tenant_id, legal_entity_id);
create index periods_tenant_status_idx
  on app.periods (tenant_id, status);
create index periods_tenant_kind_idx
  on app.periods (tenant_id, period_kind);
-- Supports findGoverningPeriod and ?asOfDate filters; covers
-- (legal_entity_id, start_date, end_date) range scans inside the tenant.
create index periods_tenant_dates_idx
  on app.periods (tenant_id, start_date, end_date);

-- -----------------------------------------------------------------------------
-- RLS — tenant isolation.
-- -----------------------------------------------------------------------------
-- Two-argument current_setting per ADR 0010: an unset GUC yields NULL (no
-- rows), not an error.

alter table app.periods enable row level security;

create policy tenant_isolation on app.periods
  for all to app_user
  using (tenant_id = current_setting('app.current_tenant_id', true)::uuid)
  with check (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

grant select, insert, update on app.periods to app_user, app_service;
-- No DELETE per ADR 0009's spirit. Period uses status (open/closed/locked)
-- rather than is_active, but the no-hard-delete rule still applies — see
-- ADR 0015.
