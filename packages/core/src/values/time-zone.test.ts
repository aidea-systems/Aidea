import { describe, expect, it } from 'vitest';
import { isErr, isOk } from './result.js';
import { TIME_ZONE_MAX_LENGTH, parseTimeZone } from './time-zone.js';

describe('parseTimeZone', () => {
  it.each([
    'Europe/Zagreb',
    'Europe/London',
    'America/Los_Angeles',
    'America/Argentina/Buenos_Aires',
    'UTC',
    // Two names the IANA database keeps for one zone: both are accepted.
    'Asia/Kolkata',
    'Asia/Calcutta',
  ])('accepts %s', (name) => {
    const result = parseTimeZone(name);
    expect(isOk(result) && result.value).toBe(name);
  });

  it.each([
    ['all lower case', 'europe/zagreb'],
    ['a differently-cased spelling of a known name', 'Europe/ZAGREB'],
    ['an abbreviation', 'CET'],
    ['a name with too many parts', 'Europe/Croatia/Zagreb/Centar'],
    ['an unknown zone', 'Europe/Atlantis'],
    ['an offset', '+01:00'],
    ['surrounding whitespace', ' Europe/Zagreb '],
    ['the empty string', ''],
    ['a name over the length limit', `Europe/${'x'.repeat(TIME_ZONE_MAX_LENGTH)}`],
  ])('refuses %s and reports the input unchanged', (_label, input) => {
    const result = parseTimeZone(input);
    expect(isErr(result) && result.error).toEqual({ kind: 'InvalidTimeZone', input });
  });
});
