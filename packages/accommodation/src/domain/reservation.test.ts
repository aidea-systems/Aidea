import { describe, expect, it } from 'vitest';
import {
  checkStatusChange,
  formatReservationCode,
  holdsRoom,
  isCalendarDate,
  metadataWithStatusEvent,
  nightsOf,
  parseReservationStatus,
  statusHistoryOf,
} from './reservation.js';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe('the nights of a stay', () => {
  it('counts the dates from arrival up to, not including, departure', () => {
    expect(nightsOf(day('2026-12-10'), day('2026-12-12'))).toBe(2);
    expect(nightsOf(day('2026-12-31'), day('2027-01-01'))).toBe(1);
    // Across the change to summer time, when a local day has 23 hours.
    expect(nightsOf(day('2027-03-27'), day('2027-03-29'))).toBe(2);
    expect(nightsOf(day('2028-02-28'), day('2028-03-01'))).toBe(2);
  });

  it('knows a calendar date from a moment', () => {
    expect(isCalendarDate(day('2026-12-10'))).toBe(true);
    expect(isCalendarDate(new Date('2026-12-10T10:00:00Z'))).toBe(false);
    expect(isCalendarDate(new Date('not a date'))).toBe(false);
  });
});

describe('a reservation’s code', () => {
  it('is its number, padded', () => {
    expect(formatReservationCode(1)).toBe('R-00001');
    expect(formatReservationCode(42)).toBe('R-00042');
    expect(formatReservationCode(123456)).toBe('R-123456');
  });
});

describe('which statuses hold a room', () => {
  it('are booked and confirmed', () => {
    expect(holdsRoom('booked')).toBe(true);
    expect(holdsRoom('confirmed')).toBe(true);
    expect(holdsRoom('cancelled')).toBe(false);
    expect(holdsRoom('no-show')).toBe(false);
  });

  it('parses the four statuses and throws on anything else', () => {
    expect(parseReservationStatus('no-show')).toBe('no-show');
    expect(() => parseReservationStatus('in-house')).toThrow(/unknown reservation status/);
  });
});

describe('changing a reservation’s status', () => {
  const dates = { arrival: day('2026-12-12'), today: day('2026-12-10') };
  const onTheDay = { arrival: day('2026-12-12'), today: day('2026-12-12') };

  it('confirms a booked reservation, once', () => {
    expect(checkStatusChange('booked', 'confirmed', dates)).toBe('ok');
    expect(checkStatusChange('confirmed', 'confirmed', dates)).toBe('same');
  });

  it('cancels a reservation that holds its room, at any time', () => {
    expect(checkStatusChange('booked', 'cancelled', dates)).toBe('ok');
    expect(checkStatusChange('confirmed', 'cancelled', onTheDay)).toBe('ok');
    expect(checkStatusChange('cancelled', 'cancelled', dates)).toBe('same');
  });

  it('marks a no-show only from the arrival date on', () => {
    expect(checkStatusChange('booked', 'no-show', dates)).toBe('too_early');
    expect(checkStatusChange('confirmed', 'no-show', onTheDay)).toBe('ok');
    expect(
      checkStatusChange('booked', 'no-show', {
        arrival: day('2026-12-12'),
        today: day('2026-12-20'),
      }),
    ).toBe('ok');
  });

  it('changes nothing of a cancelled reservation or a no-show', () => {
    expect(checkStatusChange('cancelled', 'confirmed', dates)).toBe('not_allowed');
    expect(checkStatusChange('cancelled', 'no-show', onTheDay)).toBe('not_allowed');
    expect(checkStatusChange('no-show', 'cancelled', onTheDay)).toBe('not_allowed');
    expect(checkStatusChange('no-show', 'confirmed', onTheDay)).toBe('not_allowed');
  });
});

describe('a reservation’s history of statuses', () => {
  const made = {
    status: 'booked' as const,
    at: '2026-12-10T09:00:00.000Z',
    by: 'user-1',
    note: null,
  };

  it('is empty when nothing was written, and grows by one event', () => {
    expect(statusHistoryOf({})).toEqual([]);
    const metadata = metadataWithStatusEvent({ other: 1 }, made);
    expect(metadata).toEqual({ other: 1, status_history: [made] });
    const next = metadataWithStatusEvent(metadata, {
      ...made,
      status: 'cancelled',
      note: 'Javio se',
    });
    expect(statusHistoryOf(next).map((e) => [e.status, e.note])).toEqual([
      ['booked', null],
      ['cancelled', 'Javio se'],
    ]);
    // The input is not changed.
    expect(statusHistoryOf(metadata)).toHaveLength(1);
  });

  it('throws on anything the services did not write', () => {
    expect(() => statusHistoryOf({ status_history: 'x' })).toThrow(/not a list/);
    expect(() => statusHistoryOf({ status_history: [null] })).toThrow(/not an object/);
    expect(() => statusHistoryOf({ status_history: [{ status: 'booked' }] })).toThrow(/malformed/);
    expect(() => statusHistoryOf({ status_history: [{ ...made, status: 'gone' }] })).toThrow(
      /unknown/,
    );
  });
});
