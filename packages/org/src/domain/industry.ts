/**
 * What kind of business a business unit is. The frontend opens a
 * different set of screens for each, and each has one preset of modules
 * (ADR 0018, amendment of 2026-12-07; ADR 0021).
 *
 * This is data on a business unit, not a module. Nothing in the backend
 * may branch on it to decide what a unit can do: that is what the
 * module switches are for.
 *
 * Mirrored by the DB CHECK `business_units_industry_check` (org
 * migration 0004). Adding one means updating this list, a migration for
 * the CHECK, a preset in `apps/api/src/modules.ts`, and screens in the
 * frontend.
 */
export const INDUSTRIES = ['hotel', 'cafe', 'restaurant', 'nightclub'] as const;
export type Industry = (typeof INDUSTRIES)[number];

export function isIndustry(value: unknown): value is Industry {
  return typeof value === 'string' && (INDUSTRIES as readonly string[]).includes(value);
}

/**
 * For the row to domain mapper. The column is guarded by a DB CHECK, so
 * an unknown value is a broken invariant, not bad input: throw.
 */
export function parseIndustryFromDb(raw: string, rowId: string): Industry {
  if (!isIndustry(raw)) {
    throw new Error(
      `business_units.industry: expected one of ${INDUSTRIES.join('|')}, got ${JSON.stringify(raw)} on row ${rowId}`,
    );
  }
  return raw;
}
