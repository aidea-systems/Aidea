import {
  type BusinessUnitId,
  type LegalEntityId,
  type TimeZone,
  isOk,
  parseTimeZone,
} from '@bi/core';
import type { businessUnits } from '../infrastructure/db/tables/business-units.js';
import { type Industry, parseIndustryFromDb } from './industry.js';

/**
 * Length limits. Paired with the DB CHECKs `business_units_name_check`
 * (migration 0000) and `business_units_location_check` (migration 0004);
 * see the comments there for what changing one involves (ADR 0012).
 */
export const BUSINESS_UNIT_NAME_MAX_LENGTH = 120;
export const BUSINESS_UNIT_CITY_MAX_LENGTH = 100;
export const BUSINESS_UNIT_ADDRESS_MAX_LENGTH = 200;

/**
 * The time zone of a business unit that was not given one: Croatia,
 * where the first venues are. Paired with the column default in org
 * migration 0005.
 */
export const DEFAULT_BUSINESS_UNIT_TIME_ZONE: TimeZone = timeZoneFromDb('Europe/Zagreb', 'default');

/**
 * Domain shape of a BusinessUnit row. See docs/modules/org.md.
 *
 * `legalEntityId` and `parentUnitId` are create-only: both are absent
 * from `UpdatableBusinessUnitFields`, so the type system keeps
 * `updateBusinessUnit` from changing them. `parentUnitId` is set for an
 * outlet, a unit inside another one; outlets are one level deep.
 *
 * `industry` says which screens the frontend opens for the unit. It is
 * data: backend code must not branch on it to decide what a unit can
 * do. That is what the module switches are for.
 *
 * `businessDayStartHour` is 0 to 23, in the venue's local time, and
 * `timeZone` says which local time that is. Together they turn a moment
 * into the unit's business day (`businessDateOf` in `@bi/core`).
 *
 * `name`, `city` and `address` are stored trimmed. Callers trim at
 * their boundary (the HTTP layer does); the DB CHECKs reject a value
 * that still has surrounding whitespace.
 */
export type BusinessUnit = {
  readonly id: BusinessUnitId;
  readonly tenantId: string;
  readonly legalEntityId: LegalEntityId;
  readonly name: string;
  readonly industry: Industry;
  readonly parentUnitId: BusinessUnitId | null;
  readonly city: string | null;
  readonly address: string | null;
  readonly businessDayStartHour: number;
  readonly timeZone: TimeZone;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * The exact set of fields `updateBusinessUnit` may change, per ADR 0013.
 * `city` and `address` take `null` to clear them. `metadata` replaces
 * wholesale; it is not merged.
 *
 * Changing `industry` changes which screens open. It does not touch the
 * unit's module switches.
 */
export type UpdatableBusinessUnitFields = {
  name: string;
  industry: Industry;
  city: string | null;
  address: string | null;
  businessDayStartHour: number;
  timeZone: TimeZone;
  metadata: Record<string, unknown>;
};

/**
 * Row to domain mapper. The branded column types already brand the ids,
 * and the table declares `metadata` as an untyped record; `industry`
 * and `timeZone` need narrowing.
 */
export function rowToBusinessUnit(row: typeof businessUnits.$inferSelect): BusinessUnit {
  return {
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    name: row.name,
    industry: parseIndustryFromDb(row.industry, row.id),
    parentUnitId: row.parentUnitId,
    city: row.city,
    address: row.address,
    businessDayStartHour: row.businessDayStartHour,
    timeZone: timeZoneFromDb(row.timeZone, row.id),
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * A stored time zone is one the application accepted when it was
 * written. A value that no longer parses means the column was written
 * around the application, or the runtime lost a zone it used to know:
 * a broken invariant, not bad input, so it throws.
 */
function timeZoneFromDb(raw: string, rowId: string): TimeZone {
  const parsed = parseTimeZone(raw);
  if (!isOk(parsed)) {
    throw new Error(
      `business_units.time_zone: ${JSON.stringify(raw)} is not a known time zone (row ${rowId})`,
    );
  }
  return parsed.value;
}
