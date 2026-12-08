import { describe, expect, it } from 'vitest';
import { isOk } from '../values/result.js';
import { type TimeZone, parseTimeZone } from '../values/time-zone.js';
import { businessDateOf, localCalendarDateOf } from './business-date.js';

function zone(name: string): TimeZone {
  const parsed = parseTimeZone(name);
  if (!isOk(parsed)) throw new Error(`bad fixture time zone ${name}`);
  return parsed.value;
}

const ZAGREB = zone('Europe/Zagreb');
const LOS_ANGELES = zone('America/Los_Angeles');
const UTC = zone('UTC');

/** A calendar date as this module returns it. */
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const at = (iso: string) => new Date(iso);

describe('localCalendarDateOf', () => {
  it('gives the date on the wall clock of the place, not the UTC date', () => {
    // Zagreb is one hour ahead of UTC in winter, two in summer.
    expect(localCalendarDateOf(at('2026-12-31T22:59:59Z'), ZAGREB)).toEqual(day('2026-12-31'));
    expect(localCalendarDateOf(at('2026-12-31T23:00:00Z'), ZAGREB)).toEqual(day('2027-01-01'));
    expect(localCalendarDateOf(at('2026-07-14T21:59:59Z'), ZAGREB)).toEqual(day('2026-07-14'));
    expect(localCalendarDateOf(at('2026-07-14T22:00:00Z'), ZAGREB)).toEqual(day('2026-07-15'));
    // Behind UTC, the local date is the earlier one.
    expect(localCalendarDateOf(at('2026-07-15T03:00:00Z'), LOS_ANGELES)).toEqual(day('2026-07-14'));
    expect(localCalendarDateOf(at('2026-07-15T03:00:00Z'), UTC)).toEqual(day('2026-07-15'));
  });

  it('throws on an invalid Date', () => {
    expect(() => localCalendarDateOf(new Date(Number.NaN), ZAGREB)).toThrow(/not a valid Date/);
  });
});

describe('businessDateOf', () => {
  it('is the calendar day when the business day starts at midnight', () => {
    expect(businessDateOf(at('2026-03-14T22:59:59Z'), ZAGREB, 0)).toEqual(day('2026-03-14'));
    // 00:00 local on the 15th.
    expect(businessDateOf(at('2026-03-14T23:00:00Z'), ZAGREB, 0)).toEqual(day('2026-03-15'));
  });

  it('counts the hours before the start hour to the day before', () => {
    // A night club whose day starts at 18:00. Saturday 14 March 2026, local time = UTC + 1.
    const start = 18;
    // Saturday 17:59 is still Friday's business day.
    expect(businessDateOf(at('2026-03-14T16:59:59Z'), ZAGREB, start)).toEqual(day('2026-03-13'));
    // Saturday 18:00 starts Saturday's.
    expect(businessDateOf(at('2026-03-14T17:00:00Z'), ZAGREB, start)).toEqual(day('2026-03-14'));
    // Sunday 02:00 belongs to Saturday.
    expect(businessDateOf(at('2026-03-15T01:00:00Z'), ZAGREB, start)).toEqual(day('2026-03-14'));
    // Sunday 17:59 too.
    expect(businessDateOf(at('2026-03-15T16:59:00Z'), ZAGREB, start)).toEqual(day('2026-03-14'));
  });

  it('steps back across the end of a month and of a year', () => {
    // 1 March 03:00 local, day starts at 06:00: the business day is 28 February (2026 is not a leap year).
    expect(businessDateOf(at('2026-03-01T02:00:00Z'), ZAGREB, 6)).toEqual(day('2026-02-28'));
    // 1 January 2027 02:00 local: the business day is 31 December 2026.
    expect(businessDateOf(at('2027-01-01T01:00:00Z'), ZAGREB, 6)).toEqual(day('2026-12-31'));
    // The calendar year of that same moment is already 2027.
    expect(localCalendarDateOf(at('2027-01-01T01:00:00Z'), ZAGREB)).toEqual(day('2027-01-01'));
  });

  it('follows the wall clock through both daylight-saving changes', () => {
    const start = 3;
    // Clocks go forward on 29 March 2026: 02:00 local becomes 03:00. 00:59 UTC is 01:59 local,
    // 01:00 UTC is already 03:00 local.
    expect(businessDateOf(at('2026-03-29T00:59:59Z'), ZAGREB, start)).toEqual(day('2026-03-28'));
    expect(businessDateOf(at('2026-03-29T01:00:00Z'), ZAGREB, start)).toEqual(day('2026-03-29'));
    // Clocks go back on 25 October 2026: 03:00 local becomes 02:00. 00:59 UTC is 02:59 local
    // (summer time), 01:00 UTC is 02:00 local again (winter time), 02:00 UTC is 03:00 local.
    expect(businessDateOf(at('2026-10-25T00:59:59Z'), ZAGREB, start)).toEqual(day('2026-10-24'));
    expect(businessDateOf(at('2026-10-25T01:59:59Z'), ZAGREB, start)).toEqual(day('2026-10-24'));
    expect(businessDateOf(at('2026-10-25T02:00:00Z'), ZAGREB, start)).toEqual(day('2026-10-25'));
  });

  it('uses the place, so the same moment can be two business days', () => {
    const moment = at('2026-07-15T03:00:00Z');
    expect(businessDateOf(moment, ZAGREB, 0)).toEqual(day('2026-07-15'));
    expect(businessDateOf(moment, LOS_ANGELES, 0)).toEqual(day('2026-07-14'));
  });

  it('returns a calendar date: UTC midnight exactly', () => {
    const result = businessDateOf(at('2026-03-14T13:37:42.123Z'), ZAGREB, 18);
    expect(result.toISOString()).toBe('2026-03-13T00:00:00.000Z');
  });

  it.each([-1, 24, 6.5, Number.NaN])('throws on a start hour of %s', (hour) => {
    expect(() => businessDateOf(at('2026-03-14T12:00:00Z'), ZAGREB, hour)).toThrow(
      /dayStartHour must be a whole number 0 to 23/,
    );
  });
});
