import { type Result, err, ok } from './result.js';

/**
 * The name of a time zone from the IANA database, such as
 * `Europe/Zagreb`: what turns a moment into a local date and hour for a
 * place. `UTC` is accepted too.
 *
 * Construct with `parseTimeZone`. Once a value carries the brand,
 * downstream code trusts it and may hand it to `Intl.DateTimeFormat`.
 */
export type TimeZone = string & { readonly __brand: 'TimeZone' };

export type InvalidTimeZoneError = {
  kind: 'InvalidTimeZone';
  input: string;
};

/**
 * The longest name accepted. Paired with the same DB CHECK as the shape
 * below; real names are well under it.
 */
export const TIME_ZONE_MAX_LENGTH = 64;

/**
 * The shape of an IANA name: two or three parts separated by `/`, each
 * starting with a capital letter (`Europe/Zagreb`,
 * `America/Argentina/Buenos_Aires`, `Etc/GMT+1`). Paired with the DB
 * CHECK `business_units_time_zone_check` (org migration 0005), which
 * tests the same pattern or the literal `UTC`.
 */
const IANA_SHAPE = /^[A-Z][A-Za-z0-9_+-]*(\/[A-Z][A-Za-z0-9_+-]*){1,2}$/;

/**
 * Strict parser. A name is accepted when all of these hold:
 *   - it is `UTC`, or has the shape of an IANA name (`Area/Location`);
 *   - this runtime knows the zone;
 *   - it is not a differently-cased spelling of the runtime's own name
 *     for that zone (`Europe/ZAGREB`).
 *
 * So `Europe/Zagreb`, `Asia/Kolkata` and `UTC` pass. `europe/zagreb`,
 * the abbreviation `CET`, the offset `+01:00` and anything unknown do
 * not. Nothing is trimmed or corrected.
 *
 * Two names for one zone are both accepted (`Asia/Kolkata` and the
 * older `Asia/Calcutta`): the IANA database keeps both, and which one a
 * runtime treats as the main name differs between versions. Time zones
 * are therefore not compared with each other anywhere; they are only
 * used to compute local time.
 *
 * Why strict otherwise: the value is chosen from a list or set by us,
 * never typed freely. An offset is refused because it has no daylight
 * saving, so it is wrong for half the year for a place that does.
 *
 * The set of known zones comes from the time zone data built into the
 * JavaScript runtime, so it can grow when the runtime is upgraded.
 */
export function parseTimeZone(input: string): Result<TimeZone, InvalidTimeZoneError> {
  if (input.length > TIME_ZONE_MAX_LENGTH || (input !== 'UTC' && !IANA_SHAPE.test(input))) {
    return err({ kind: 'InvalidTimeZone', input });
  }
  let runtimeName: string;
  try {
    runtimeName = new Intl.DateTimeFormat('en', { timeZone: input }).resolvedOptions().timeZone;
  } catch {
    // Intl throws a RangeError for a name it does not know.
    return err({ kind: 'InvalidTimeZone', input });
  }
  if (runtimeName !== input && runtimeName.toLowerCase() === input.toLowerCase()) {
    return err({ kind: 'InvalidTimeZone', input });
  }
  return ok(input as TimeZone);
}
