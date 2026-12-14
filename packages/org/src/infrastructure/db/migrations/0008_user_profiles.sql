-- app.user_profiles: what the organisation knows about a signed-in user
-- (ADR 0026, decision 11; docs/modules/org.md, "UserProfile").
--
-- Tenant-scoped, one row per user and tenant, keyed by the two: there
-- is no generated id, because a profile is addressed by its user (the
-- same carve-out as till_settings, keyed by its business unit). There
-- is no is_active either: the profile describes a user and opens
-- nothing. Whether the user may enter the tenant is
-- app.user_tenant_access (ADR 0010), and a second flag here would be a
-- second answer to that question. Profiles are never deleted.

create table app.user_profiles (
  tenant_id uuid not null references app.tenants(id),

  -- The sign-in account: an id of Supabase Auth (auth.users). No
  -- foreign key, like every reference into Supabase's schemas.
  user_id uuid not null,

  -- The name screens show where this user did something. Null until
  -- someone gives one. The length is paired with USER_NAME_MAX_LENGTH in
  --   packages/org/src/domain/user-profile.ts
  display_name text
    constraint user_profiles_display_name_check
    check (
      display_name is null
      or (display_name = btrim(display_name, E' \t\n\r')
          and char_length(display_name) between 1 and 120)
    ),

  -- The address the person was added with, to be shown beside the name.
  -- It is a copy: nothing signs in with it and nothing compares it with
  -- the sign-in service. Null for a user who was there before profiles
  -- existed. Personal data; never logged. The length is paired with
  -- USER_EMAIL_MAX_LENGTH in the same file.
  email text
    constraint user_profiles_email_check
    check (
      email is null
      or (email = btrim(email, E' \t\n\r') and char_length(email) between 3 and 254)
    ),

  -- The staff member this user is, if any. A plain FK: it guarantees
  -- existence, not same-tenant (FK checks do not go through RLS); the
  -- service reads the staff member under RLS before it links.
  staff_member_id uuid
    constraint user_profiles_staff_member_fk
    references app.staff_members(id),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint user_profiles_pkey primary key (tenant_id, user_id)
);

-- A staff member is at most one user.
create unique index user_profiles_staff_member_unique
  on app.user_profiles (tenant_id, staff_member_id)
  where staff_member_id is not null;

alter table app.user_profiles enable row level security;

create policy tenant_isolation on app.user_profiles
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.user_profiles to app_user, app_service;
-- No DELETE per ADR 0009.

-- Everyone who may enter a tenant, or holds a role in one, gets a
-- profile, so that the list of users is complete from the first day and
-- a role can be handed to each of them. Neither a name nor an address
-- is known here: the sign-in service holds the address, and a migration
-- of this schema does not read another's tables.
insert into app.user_profiles (tenant_id, user_id)
select tenant_id, user_id from app.user_tenant_access where is_active
union
select tenant_id, user_id from app.access_grants where revoked_at is null;
