-- Extract party tax IDs from the jsonb array on app.parties into a normalized
-- child table. See ADR 0013 (the migration safety pattern: backfill, verify
-- count match, then drop the old representation) and the Session 1.2 backlog
-- entry resolved by this migration (per-LegalEntity OIB uniqueness across
-- non-self Parties — implementable here, unimplementable on the jsonb shape).
--
-- The flow is:
--   1. Create app.party_tax_ids with denormalized party_type for the partial
--      unique index (cross-table predicates aren't expressible directly).
--   2. Backfill from app.parties.tax_ids (jsonb array of {kind, value, country}).
--   3. Verify that COUNT(party_tax_ids) == SUM(jsonb_array_length(parties.tax_ids))
--      before dropping the old column. With no production data today, both sides
--      are zero and the check trivially passes; the verification is structural
--      and protects future runs of the migration shape.
--   4. Drop app.parties.tax_ids.
--
-- party_type is denormalized so that a single partial unique index can express
-- "OIB unique within a LegalEntity for non-self Parties". A trigger or
-- function-based index would also work; the denormalization is the simplest
-- option and keeps the constraint visible at the schema layer (ADR 0012's
-- spirit: encode invariants where they're enforceable).

-- -----------------------------------------------------------------------------
-- app.party_tax_ids
-- -----------------------------------------------------------------------------

create table app.party_tax_ids (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),
  legal_entity_id uuid not null references app.legal_entities(id),
  party_id uuid not null references app.parties(id),
  party_type text not null,
  kind text not null,
  value text not null,
  country text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- The kind CHECK is paired with the PartyTaxIdKind discriminator in
  -- @bi/financial/domain/party-tax-id.ts. Adding a new kind requires:
  --   1. Update the PartyTaxIdKind union in domain types and Drizzle schema.
  --   2. New migration that drops and recreates this CHECK with the new value.
  -- Both must land in the same change set. See ADR 0012.
  constraint party_tax_ids_kind_check
    check (kind in ('oib', 'vat', 'other')),
  -- The party_type CHECK is paired with the PartyType discriminator in
  -- @bi/financial/domain/party.ts (and the parties.type CHECK in migration
  -- 0004) BUT excludes 'self'. Self-Parties cannot have tax_id rows; the OIB
  -- of a self-Party lives on its parent LegalEntity. The companion CHECK on
  -- parties.type accepts all four values (company, individual, government,
  -- self); this CHECK accepts only the three non-self values.
  --
  -- Adding a new non-self party type requires:
  --   1. Update the PartyType union in domain types and Drizzle schema.
  --   2. New migration that drops and recreates BOTH parties.type CHECK
  --      AND party_tax_ids.party_type CHECK with the new value.
  -- Both must land in the same change set. See ADR 0012.
  constraint party_tax_ids_party_type_check
    check (party_type in ('company', 'individual', 'government'))
);

create index party_tax_ids_tenant_id_idx
  on app.party_tax_ids (tenant_id);

create index party_tax_ids_party_id_idx
  on app.party_tax_ids (party_id);

-- Per-LegalEntity OIB uniqueness across non-self Parties. The party_type
-- predicate is satisfied by the CHECK above (rows are never 'self'); the
-- predicate is kept on the index for clarity and as documentation.
create unique index party_tax_ids_legal_entity_oib_unique
  on app.party_tax_ids (legal_entity_id, kind, value)
  where kind = 'oib' and party_type <> 'self';

-- -----------------------------------------------------------------------------
-- RLS - tenant isolation.
-- -----------------------------------------------------------------------------
-- Tenant-scoped table. Two-argument current_setting per ADR 0010: an unset GUC
-- yields NULL (no rows), not an error.

alter table app.party_tax_ids enable row level security;

create policy tenant_isolation on app.party_tax_ids
  for all to app_user
  using (tenant_id = current_setting('app.current_tenant_id', true)::uuid)
  with check (tenant_id = current_setting('app.current_tenant_id', true)::uuid);

grant select, insert, update on app.party_tax_ids to app_user, app_service;

-- -----------------------------------------------------------------------------
-- Backfill from app.parties.tax_ids.
-- -----------------------------------------------------------------------------

insert into app.party_tax_ids (
  tenant_id, legal_entity_id, party_id, party_type, kind, value, country
)
select
  p.tenant_id,
  p.legal_entity_id,
  p.id as party_id,
  p.type as party_type,
  elem ->> 'kind'    as kind,
  elem ->> 'value'   as value,
  elem ->> 'country' as country
from app.parties p,
     jsonb_array_elements(p.tax_ids) as elem
where jsonb_array_length(p.tax_ids) > 0;

-- -----------------------------------------------------------------------------
-- Verification — count match before dropping the old column.
-- -----------------------------------------------------------------------------
-- ADR 0013 safety pattern. With no production data today, source_count and
-- target_count are both 0 and the check trivially passes; the verification is
-- structurally sound and will catch real divergence (failed elem extraction,
-- WHERE filter mismatch, etc.) when this migration shape is reused.

do $$
declare
  source_count int;
  target_count int;
begin
  select coalesce(sum(jsonb_array_length(tax_ids)), 0)::int
    into source_count
    from app.parties;
  select count(*)::int
    into target_count
    from app.party_tax_ids;
  if source_count <> target_count then
    raise exception
      'party_tax_ids backfill verification failed: source=% target=%',
      source_count, target_count;
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- Drop the old representation.
-- -----------------------------------------------------------------------------

alter table app.parties drop column tax_ids;
