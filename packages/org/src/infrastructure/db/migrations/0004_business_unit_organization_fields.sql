-- app.business_units gains what the frontend's organization needs
-- (ADR 0021, and the amendment of 2026-12-07 to ADR 0018): an industry,
-- an optional parent for outlets, where the venue is, and the hour its
-- business day starts. See docs/modules/org.md "BusinessUnit".

alter table app.business_units
  -- What kind of business the unit is. It decides which screens the
  -- frontend opens and which preset applies at creation. Data, not a
  -- module: nothing else in the schema is named after an industry.
  add column industry text,

  -- Set for an outlet: a business unit inside another one (a hotel's
  -- restaurant or bar). Immutable after creation at the application
  -- layer, which is what keeps outlets one level deep: a unit created
  -- without a parent can never gain one, so the service only has to
  -- check the parent at creation.
  add column parent_unit_id uuid,

  -- Where the venue is, as free text. Stored trimmed. The length limits
  -- in business_units_location_check below are paired with
  -- BUSINESS_UNIT_CITY_MAX_LENGTH and BUSINESS_UNIT_ADDRESS_MAX_LENGTH in
  --   packages/org/src/domain/business-unit.ts
  add column city text,
  add column address text,

  -- The hour, in the venue's local time, at which its business day
  -- starts. 0 is midnight. A night club's is 18: a sale at 02:00 belongs
  -- to the night that began the evening before.
  add column business_day_start_hour integer not null default 0;

-- Rows that predate the column. No production data exists: these are
-- development and test fixtures, and any industry is as good as another
-- for them. A deployment with real business units would need a real
-- backfill here instead.
update app.business_units set industry = 'cafe' where industry is null;

alter table app.business_units
  alter column industry set not null,

  -- The closed set is paired with INDUSTRIES in
  --   packages/org/src/domain/industry.ts
  -- Adding an industry (per ADR 0012) means updating that list, a new
  -- migration that drops and recreates this CHECK, a preset for it in
  -- apps/api/src/modules.ts, and a set of screens in the frontend.
  add constraint business_units_industry_check
    check (industry in ('hotel', 'cafe', 'restaurant', 'nightclub')),

  add constraint business_units_location_check
    check (
      (city is null or (city = btrim(city, E' \t\n\r') and char_length(city) between 1 and 100))
      and (address is null
        or (address = btrim(address, E' \t\n\r') and char_length(address) between 1 and 200))
    ),

  add constraint business_units_business_day_start_hour_check
    check (business_day_start_hour between 0 and 23),

  add constraint business_units_not_own_parent_check
    check (parent_unit_id is null or parent_unit_id <> id),

  -- "The parent exists" and "the outlet is in the parent's legal entity"
  -- in one foreign key, via business_units_id_legal_entity_unique from
  -- migration 0000. MATCH SIMPLE: skipped while parent_unit_id is null.
  add constraint business_units_parent_in_legal_entity_fk
    foreign key (parent_unit_id, legal_entity_id)
    references app.business_units(id, legal_entity_id) match simple;

-- "The outlets of this unit". Partial: most units are not outlets.
create index business_units_tenant_parent_idx
  on app.business_units (tenant_id, parent_unit_id)
  where parent_unit_id is not null;
