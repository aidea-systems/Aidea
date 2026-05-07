-- Domain entity: app.source_records.
--
-- The append-only audit table that captures every external record entering
-- the system verbatim. Carve-out from ADR 0009 (no is_active /
-- deactivated_at): SourceRecords are append-only audit data, never deleted
-- or deactivated. The "deletion forbidden" rule extends to ALL
-- SourceRecords — including operator typos via the manual-entry path.
-- Correction is achieved by ingesting a fresh corrected record; the
-- typo'd row stays. Phase 4's reconciliation_status='superseded' is the
-- eventual escape hatch.
--
-- Field-set in 1.6 is the "adapter half" only. The matching/reconciliation
-- cluster (matched_entity_type, matched_entity_id, match_confidence,
-- reconciliation_status) is deferred to Phase 4 and lands in a future
-- migration alongside the matching code.
--
-- See:
--   - ADR 0008 (preservation of every external record)
--   - ADR 0009 (no hard deletes; SourceRecord carve-out)
--   - ADR 0010 (tenant-scoped table conventions)
--   - ADR 0012 (closed-enum + paired-TS pattern)
--   - docs/domain-model.md "SourceRecord"

-- -----------------------------------------------------------------------------
-- app.source_records
-- -----------------------------------------------------------------------------

create table app.source_records (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),
  legal_entity_id uuid not null references app.legal_entities(id),

  -- The source_system CHECK is paired with SOURCE_SYSTEMS / SourceSystem in:
  --   packages/financial/src/infrastructure/db/tables/source-records.ts
  --   packages/financial/src/domain/source-record.ts
  -- Currently used: 'manual_entry' (the human-mediated ingestion path).
  -- Reserved for future adapters per ADR 0008 / docs/domain-model.md:
  --   'erste_bank', 'pantheon_erp', 'fiskalizacija', and a future POS
  --   vendor (Remaris vs Mikrocop unresolved at time of writing — see
  --   backlog "POS vendor naming reconciliation").
  -- Adding a new value requires (per ADR 0012):
  --   1. Update SOURCE_SYSTEMS / SourceSystem in both TS files.
  --   2. New migration that drops and recreates this CHECK with the new
  --      value.
  --   3. The adapter's first-action-write-SourceRecord code path lands
  --      in the same change set (per ADR 0008's preservation-first rule).
  source_system text not null
    constraint source_records_source_system_check
    check (source_system in ('manual_entry')),

  -- source_record_type is OPEN text (not closed-enum) per ADR 0008's
  -- prose ending "etc." — adapter-specific, with a recommended-but-not-
  -- enforced canonical set (bank_transaction, pos_receipt,
  -- erp_invoice_export, erp_payment_export). The format CHECK enforces
  -- the lowercase-snake convention so typos like 'BankTransaction' or
  -- 'bank-transaction' are rejected at write time. Must start with a
  -- letter; underscores and digits allowed after.
  source_record_type text not null
    constraint source_records_record_type_format_check
    check (source_record_type ~ '^[a-z][a-z0-9_]*$'),

  external_id text not null,
  received_at timestamptz not null default now(),
  source_timestamp timestamptz,
  raw_payload jsonb not null,
  -- SHA-256 hex of canonical-JSON-stringified raw_payload. Computed at
  -- ingestion (canonicalJsonStringify in @bi/core/utils). Indexed for
  -- duplicate-detection lookups; the listing endpoint exposes
  -- ?payloadHash= so operators can find dup-shaped payloads across
  -- different external_ids.
  payload_hash text not null,
  normalized_data jsonb,
  -- jsonb array of ProcessingErrorEntry shape (typed in domain code, not
  -- DB-enforced). Default empty array. Manual entries always store [].
  processing_errors jsonb not null default '[]'::jsonb,
  -- For manual entries, set to received_at at ingest time (preservation
  -- = processing; there is no async normalization). Future adapters with
  -- deferred normalization will set this when normalization completes.
  processed_at timestamptz,
  notes text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- created_by is intentionally un-FK'd. It accepts SYSTEM_ACTOR_ID
  -- (the sentinel UUID '00000000-0000-0000-0000-000000000001') for
  -- system-originated ingestion (seed, future scheduled adapters), as
  -- well as real auth.users.id values for user-initiated manual entries.
  -- Mirrors the periods.created_by precedent (migration 0012). See
  -- ADR 0010 (SYSTEM_ACTOR_ID) and ADR 0008.
  created_by uuid not null
);

-- -----------------------------------------------------------------------------
-- Uniques and indexes.
-- -----------------------------------------------------------------------------

-- Composite unique to enable future Transaction composite-FK targets
-- (Phase 2): (source_record_id, legal_entity_id) ->
-- source_records(id, legal_entity_id) will preserve the same-LegalEntity
-- invariant for posted Transactions referencing a SourceRecord. Mirrors
-- accounts_id_legal_entity_unique (0007), parties_id_legal_entity_unique
-- (0010), and periods_id_legal_entity_unique (0012).
create unique index source_records_id_legal_entity_unique
  on app.source_records (id, legal_entity_id);

-- Idempotency per ADR 0008. Tenant-scoped per ADR 0010 / CLAUDE.md
-- ("Cross-tenant uniqueness leaks existence between tenants. Default to
-- (tenant_id, ...) for unique constraints").
create unique index source_records_tenant_system_external_unique
  on app.source_records (tenant_id, source_system, external_id);

-- Composite indexes leading with tenant_id per CLAUDE.md.
create index source_records_tenant_legal_entity_idx
  on app.source_records (tenant_id, legal_entity_id);
create index source_records_tenant_received_idx
  on app.source_records (tenant_id, received_at);
create index source_records_tenant_record_type_idx
  on app.source_records (tenant_id, source_record_type);
create index source_records_tenant_payload_hash_idx
  on app.source_records (tenant_id, payload_hash);

-- -----------------------------------------------------------------------------
-- RLS — tenant isolation.
-- -----------------------------------------------------------------------------
-- Two-argument current_setting per ADR 0010: an unset GUC yields NULL (no
-- rows), not an error.

alter table app.source_records enable row level security;

create policy tenant_isolation on app.source_records
  for all to app_user
  using (tenant_id = current_setting('app.current_tenant_id', true)::uuid)
  with check (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

grant select, insert, update on app.source_records to app_user, app_service;
-- No DELETE per ADR 0009: SourceRecords are append-only audit data,
-- never deleted or deactivated. Even unlinked records (e.g., operator
-- typos in manual entries) are preserved — correction is via ingesting
-- a fresh record. See ADR 0008's "Field-set clarifications" amendment.
