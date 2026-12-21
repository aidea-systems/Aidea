import { describe, expect, it } from 'vitest';
import { lastShiftChange } from './seed-tasks-demo.js';

/**
 * What the seed's handover notes are dated by: the last change of shift
 * at the hotel, by its own clock. Zagreb is an hour ahead of UTC in
 * December and two in July.
 */
describe('lastShiftChange', () => {
  const ZAGREB = 'Europe/Zagreb';
  const at = (utc: string) => {
    const change = lastShiftChange(new Date(utc), ZAGREB);
    return [change.at.toISOString(), change.ended];
  };

  it('is the morning change for someone reading at the start of the day', () => {
    // 08:17 in Zagreb: the night handed over at 06:00.
    expect(at('2026-12-21T07:17:00.000Z')).toEqual(['2026-12-21T05:00:00.000Z', 'Evening']);
  });

  it('is the change before, while the latest is less than half an hour old', () => {
    // 14:10: the 14:00 change is too fresh to have been read.
    expect(at('2026-12-21T13:10:00.000Z')).toEqual(['2026-12-21T05:00:00.000Z', 'Evening']);
    // 14:45: the morning shift handed over at 14:00.
    expect(at('2026-12-21T13:45:00.000Z')).toEqual(['2026-12-21T13:00:00.000Z', 'Morning']);
  });

  it('reaches back over midnight', () => {
    // 23:00, and 03:00 the next morning: the afternoon shift handed over at 22:00.
    expect(at('2026-12-21T22:00:00.000Z')).toEqual(['2026-12-21T21:00:00.000Z', 'Afternoon']);
    expect(at('2026-12-22T02:00:00.000Z')).toEqual(['2026-12-21T21:00:00.000Z', 'Afternoon']);
  });

  it('goes by the venue’s clock, summer and winter', () => {
    // 09:00 in Zagreb in July is 07:00 UTC; the 06:00 change was at 04:00 UTC.
    expect(at('2026-07-15T07:00:00.000Z')).toEqual(['2026-07-15T04:00:00.000Z', 'Evening']);
  });
});
