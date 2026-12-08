-- A business unit says which time zone its clock is in (ADR 0022,
-- decision 4; docs/modules/org.md, "The business day").
--
-- Migration 0004 added the hour a unit's business day starts, "in the
-- venue's local time", and nothing said which local time that is. The
-- till has to turn the moment of a sale into a business date, so the
-- zone is needed now.

alter table app.business_units
  -- An IANA time zone name. Every existing unit, and every new one
  -- unless told otherwise, is in Croatia. Paired with
  -- DEFAULT_BUSINESS_UNIT_TIME_ZONE in
  --   packages/org/src/domain/business-unit.ts
  add column time_zone text not null default 'Europe/Zagreb',

  -- The shape of a name, not whether the zone exists: the list of zones
  -- belongs to the time zone database, which the application has and a
  -- CHECK does not. parseTimeZone in
  --   packages/core/src/values/time-zone.ts
  -- tests this same pattern and length (IANA_SHAPE, TIME_ZONE_MAX_LENGTH)
  -- and then asks the runtime whether it knows the zone. Changing either
  -- there means a new migration that recreates this CHECK (ADR 0012).
  add constraint business_units_time_zone_check
    check (
      char_length(time_zone) <= 64
      and (
        time_zone = 'UTC'
        or time_zone ~ '^[A-Z][A-Za-z0-9_+-]*(/[A-Z][A-Za-z0-9_+-]*){1,2}$'
      )
    );
