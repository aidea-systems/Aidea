-- app.access_grants: a role a signed-in user holds at a place in the
-- organisation (ADR 0026; docs/modules/org.md, "AccessGrant").
--
-- Tenant-scoped. A grant is written once and afterwards only taken
-- back: there is no is_active, because revoked_at is the row's whole
-- lifecycle (the same kind of carve-out from ADR 0009's column set as
-- staff_sessions). Handing the same role out again is a new row. The
-- no-delete rule itself applies.

create table app.access_grants (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),

  -- The sign-in account: an id of Supabase Auth (auth.users). No
  -- foreign key, like every reference into Supabase's schemas. Whether
  -- the user may enter this tenant at all is app.user_tenant_access's
  -- to say (ADR 0010); a grant without that row is unreachable.
  user_id uuid not null,

  -- The role's id, e.g. 'front-office'. Only its shape is checked here.
  -- Which ids name a role is decided by code (apps/api/src/access.ts),
  -- because a role names what it allows in modules that depend on org;
  -- the service checks the id against the list it is handed. The shape
  -- is paired with ROLE_ID_PATTERN in
  --   packages/org/src/domain/access-grant.ts
  role_id text not null
    constraint access_grants_role_id_format_check
    check (role_id ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),

  -- Where the role is held. A closed set, paired with GRANT_PLACE_KINDS
  -- in the same file. Adding a kind (ADR 0012): update that list, the
  -- reach rule beside it, and a migration that recreates the two CHECKs
  -- below and adds the kind's unique index.
  place_kind text not null
    constraint access_grants_place_kind_check
    check (place_kind in ('group', 'company', 'unit')),

  -- Plain FKs: they guarantee existence, not same-tenant (FK checks do
  -- not go through RLS). The service looks the place up under RLS
  -- before it inserts.
  legal_entity_id uuid
    constraint access_grants_legal_entity_fk
    references app.legal_entities(id),
  business_unit_id uuid
    constraint access_grants_business_unit_fk
    references app.business_units(id),

  -- For a grant at a venue: whether it also reaches the venue's outlets.
  with_outlets boolean not null default false,

  granted_at timestamptz not null default now(),
  -- A user's id, or SYSTEM_ACTOR_ID (@bi/core) for the migration, the
  -- seed and the command that adds a person. No FK, like created_by on
  -- app.periods.
  granted_by uuid not null,

  -- Null while the grant stands.
  revoked_at timestamptz,
  revoked_by uuid,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Each kind of place names exactly what it needs and nothing else.
  constraint access_grants_place_consistency_check
    check (
      (place_kind = 'group'
        and legal_entity_id is null and business_unit_id is null and not with_outlets)
      or (place_kind = 'company'
        and legal_entity_id is not null and business_unit_id is null and not with_outlets)
      or (place_kind = 'unit'
        and legal_entity_id is null and business_unit_id is not null)
    ),
  constraint access_grants_revoked_consistency_check
    check ((revoked_at is null) = (revoked_by is null))
);

-- A user holds a role at a place at most once at a time. One index per
-- kind of place, because the columns that name the place differ.
create unique index access_grants_standing_at_group_unique
  on app.access_grants (tenant_id, user_id, role_id)
  where place_kind = 'group' and revoked_at is null;

create unique index access_grants_standing_at_company_unique
  on app.access_grants (tenant_id, user_id, role_id, legal_entity_id)
  where place_kind = 'company' and revoked_at is null;

create unique index access_grants_standing_at_unit_unique
  on app.access_grants (tenant_id, user_id, role_id, business_unit_id)
  where place_kind = 'unit' and revoked_at is null;

-- "What does this user hold?", read on every authenticated request.
create index access_grants_tenant_user_standing_idx
  on app.access_grants (tenant_id, user_id)
  where revoked_at is null;

-- A grant that was taken back does not change again, for anyone. The
-- grants below already limit the application roles to the revocation
-- columns; this holds the other half, that revoking happens once.
--
-- SECURITY INVOKER with a pinned search_path, the form of
-- app.check_transaction_balance (financial migration 0015).
create function app.refuse_change_to_revoked_access_grant()
returns trigger
language plpgsql
security invoker
set search_path = app, pg_catalog
as $$
begin
  if old.revoked_at is not null then
    raise exception 'Access grant % was taken back and cannot be changed', old.id
      using errcode = '23000', constraint = 'access_grants_revoked_immutable';
  end if;
  return new;
end;
$$;

create trigger access_grants_revoked_immutable
  before update on app.access_grants
  for each row
  execute function app.refuse_change_to_revoked_access_grant();

alter table app.access_grants enable row level security;

create policy tenant_isolation on app.access_grants
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- A grant is inserted, and then only taken back: the application roles
-- may update the two revocation columns and updated_at, nothing else.
grant select, insert on app.access_grants to app_user, app_service;
grant update (revoked_at, revoked_by, updated_at) on app.access_grants to app_user, app_service;
-- No DELETE per ADR 0009.

-- Everyone who could enter a tenant before this migration could do
-- everything in it. They keep that: each becomes 'owner' at the group
-- (ADR 0026, decision 8), handed out by the system actor
-- (SYSTEM_ACTOR_ID in @bi/core). Narrower roles are handed out
-- afterwards. 'owner' is the id the role list in apps/api gives the
-- role that holds every permission; it is written here once, as a fact
-- of the day this ran, and org's code never names it.
insert into app.access_grants (tenant_id, user_id, role_id, place_kind, granted_by)
select access.tenant_id,
       access.user_id,
       'owner',
       'group',
       '00000000-0000-0000-0000-000000000001'
from app.user_tenant_access access
where access.is_active;
