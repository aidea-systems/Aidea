import type { TimeZone } from '../values/time-zone.js';

/**
 * Turning a moment into a date for a place.
 *
 * Dates here follow the convention used across the platform: a calendar
 * date is a `Date` at UTC midnight (`2026-03-14T00:00:00.000Z` is
 * 14 March, whatever the place). Moments are ordinary `Date`s.
 *
 * Both functions are pure: the moment is an argument, never read from a
 * clock.
 */

type LocalParts = { year: number; month: number; day: number; hour: number };

/** The wall-clock date and hour of a moment in a time zone. */
function localParts(moment: Date, timeZone: TimeZone): LocalParts {
  if (Number.isNaN(moment.getTime())) {
    throw new Error('business-date: the moment is not a valid Date');
  }
  // hourCycle h23 keeps midnight as hour 0; the default for some locales
  // writes it as 24.
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(moment);

  const read = (type: Intl.DateTimeFormatPartTypes): number => {
    const part = parts.find((p) => p.type === type);
    const value = part === undefined ? Number.NaN : Number(part.value);
    if (!Number.isInteger(value)) {
      throw new Error(`business-date: could not read "${type}" of the local time`);
    }
    return value;
  };
  return { year: read('year'), month: read('month'), day: read('day'), hour: read('hour') };
}

/**
 * The calendar date a moment falls on in a time zone, as a `Date` at UTC
 * midnight. 31 December 23:30 UTC is 1 January in `Europe/Zagreb`.
 */
export function localCalendarDateOf(moment: Date, timeZone: TimeZone): Date {
  const { year, month, day } = localParts(moment, timeZone);
  return new Date(Date.UTC(year, month - 1, day));
}

/**
 * The business day a moment belongs to, as a `Date` at UTC midnight.
 *
 * A business day starts at `dayStartHour` (0 to 23) in the place's local
 * time and is named after the calendar date it starts on. So the
 * business day is the local calendar date, or the day before when the
 * local hour is earlier than the start hour. With a start hour of 18,
 * Saturday 02:00 belongs to Friday; with 0, the business day is the
 * calendar day.
 *
 * Daylight saving needs no special case: the local hour comes from the
 * time zone, so on the night the clocks change a business day is simply
 * an hour shorter or longer.
 *
 * Throws on a start hour that is not a whole number from 0 to 23. The
 * value comes from a column with that CHECK, so anything else is a bug.
 */
export function businessDateOf(moment: Date, timeZone: TimeZone, dayStartHour: number): Date {
  if (!Number.isInteger(dayStartHour) || dayStartHour < 0 || dayStartHour > 23) {
    throw new Error(
      `businessDateOf: dayStartHour must be a whole number 0 to 23, got ${dayStartHour}`,
    );
  }
  const { year, month, day, hour } = localParts(moment, timeZone);
  // Date.UTC normalizes day 0 to the last day of the month before, which
  // is exactly "the day before" across month and year ends.
  return new Date(Date.UTC(year, month - 1, hour < dayStartHour ? day - 1 : day));
}
