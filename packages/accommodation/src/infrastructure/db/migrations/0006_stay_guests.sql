-- app.stay_guests: one person who sleeps in the hotel on a reservation,
-- with the particulars the law asks a hotel to record and report
-- (ADR 0027, decision 1; docs/modules/accommodation.md, "StayGuest").
--
-- The fields are the eVisitor rulebook's list (Pravilnik o sustavu
-- eVisitor, NN 43/2020, čl. 4 st. 2) less what the stay itself knows:
-- a guest's arrival and departure are the moments of the stay's
-- check-in and check-out.
--
-- Tenant-scoped. All of it is personal data. A guest entered by mistake
-- is marked as removed, never deleted; there is no is_active, because
-- removed_at is the row's whole lifecycle (the same kind of carve-out
-- from ADR 0009's column set as a stay charge that was taken off).

create table app.stay_guests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),
  business_unit_id uuid not null,
  reservation_id uuid not null,

  -- Lengths are paired with GUEST_NAME_MAX_LENGTH, GUEST_CITY_MAX_LENGTH,
  -- GUEST_ADDRESS_MAX_LENGTH and DOCUMENT_NUMBER_MAX_LENGTH in
  --   packages/accommodation/src/domain/stay-guest.ts
  given_name text not null
    constraint stay_guests_given_name_check
    check (given_name = btrim(given_name, E' \t\n\r') and char_length(given_name) between 1 and 80),
  surname text not null
    constraint stay_guests_surname_check
    check (surname = btrim(surname, E' \t\n\r') and char_length(surname) between 1 and 80),

  -- The two values a report to eVisitor takes. A closed set, paired
  -- with GUEST_SEXES in the same file. Adding one (ADR 0012): update
  -- that list, and a migration that recreates this CHECK.
  sex text not null
    constraint stay_guests_sex_check
    check (sex in ('female', 'male')),

  date_of_birth date not null,

  -- ISO 3166-1 alpha-3. Only the shape is checked here: the list of
  -- countries changes without a migration and lives in code, as
  -- COUNTRIES in
  --   packages/accommodation/src/domain/countries.ts
  country_of_birth text not null
    constraint stay_guests_country_of_birth_check check (country_of_birth ~ '^[A-Z]{3}$'),
  city_of_birth text not null
    constraint stay_guests_city_of_birth_check
    check (city_of_birth = btrim(city_of_birth, E' \t\n\r') and char_length(city_of_birth) between 1 and 100),
  citizenship text not null
    constraint stay_guests_citizenship_check check (citizenship ~ '^[A-Z]{3}$'),
  country_of_residence text not null
    constraint stay_guests_country_of_residence_check check (country_of_residence ~ '^[A-Z]{3}$'),
  city_of_residence text not null
    constraint stay_guests_city_of_residence_check
    check (
      city_of_residence = btrim(city_of_residence, E' \t\n\r')
      and char_length(city_of_residence) between 1 and 100
    ),
  -- Street and number. The report takes it as optional.
  residence_address text
    constraint stay_guests_residence_address_check
    check (
      residence_address is null
      or (residence_address = btrim(residence_address, E' \t\n\r')
          and char_length(residence_address) between 1 and 200)
    ),

  -- The identity document the particulars were read from. A closed set
  -- of our own, paired with DOCUMENT_TYPES in stay-guest.ts; eVisitor's
  -- own codes are a real client's to map (ADR 0027, "Not verified").
  document_type text not null
    constraint stay_guests_document_type_check
    check (document_type in ('identity-card', 'passport', 'other')),
  -- Typed in from the document; no copy of the document is kept
  -- anywhere. Erased once the guest's departure has been reported
  -- (ADR 0027, decision 3): then null, with the moment beside it.
  document_number text
    constraint stay_guests_document_number_check
    check (
      document_number is null
      or (document_number = btrim(document_number, E' \t\n\r')
          and char_length(document_number) between 1 and 40)
    ),
  document_erased_at timestamptz,

  -- The basis on which the guest pays no tourist tax (Zakon o
  -- turističkoj pristojbi, čl. 4 and 5), or null. A child's exemption
  -- and the half for ages 12 to 17 follow from the date of birth and
  -- are not stored. A closed set, paired with TAX_EXEMPTIONS in
  -- stay-guest.ts.
  tax_exemption text
    constraint stay_guests_tax_exemption_check
    check (
      tax_exemption is null
      or tax_exemption in (
        'disability', 'disability-companion', 'work', 'school-trip',
        'social-care', 'student', 'local-resident'
      )
    ),

  -- Null while the guest stands on the stay.
  removed_at timestamptz,
  removed_by uuid,

  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- The number is there until it is erased, and erased once.
  constraint stay_guests_document_erased_consistency_check
    check ((document_number is null) = (document_erased_at is not null)),
  constraint stay_guests_removed_consistency_check
    check ((removed_at is null) = (removed_by is null)),

  -- A guest is a guest of a reservation of the same venue.
  constraint stay_guests_reservation_in_business_unit_fk
    foreign key (reservation_id, business_unit_id)
    references app.room_reservations(id, business_unit_id)
);

-- "The guests of this stay", in the order they were entered.
create index stay_guests_tenant_reservation_idx
  on app.stay_guests (tenant_id, reservation_id, created_at);

-- One person is on a stay once: the same document cannot be entered
-- twice among a stay's standing guests. An erased number is null and
-- takes no part.
create unique index stay_guests_one_document_per_stay
  on app.stay_guests (tenant_id, reservation_id, document_type, document_number, country_of_residence)
  where removed_at is null and document_number is not null;

alter table app.stay_guests enable row level security;

create policy tenant_isolation on app.stay_guests
  for all to app_user
  using (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

grant select, insert, update on app.stay_guests to app_user, app_service;
-- No DELETE per ADR 0009.
