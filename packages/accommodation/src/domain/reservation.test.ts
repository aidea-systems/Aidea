import { describe, expect, it } from 'vitest';
import {
  blocksStay,
  checkCheckIn,
  checkStatusChange,
  formatReservationCode,
  heldUntil,
  holdsRoom,
  isCalendarDate,
  isExpected,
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
  it('are booked, confirmed and in-house', () => {
    expect(holdsRoom('booked')).toBe(true);
    expect(holdsRoom('confirmed')).toBe(true);
    expect(holdsRoom('in-house')).toBe(true);
    expect(holdsRoom('checked-out')).toBe(false);
    expect(holdsRoom('cancelled')).toBe(false);
    expect(holdsRoom('no-show')).toBe(false);
  });

  it('expects a guest only while booked or confirmed', () => {
    expect(isExpected('booked')).toBe(true);
    expect(isExpected('confirmed')).toBe(true);
    expect(isExpected('in-house')).toBe(false);
    expect(isExpected('checked-out')).toBe(false);
  });

  it('parses the six statuses and throws on anything else', () => {
    expect(parseReservationStatus('no-show')).toBe('no-show');
    expect(parseReservationStatus('in-house')).toBe('in-house');
    expect(parseReservationStatus('checked-out')).toBe('checked-out');
    expect(() => parseReservationStatus('checked-in')).toThrow(/unknown reservation status/);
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

describe('a guest in the house, or gone', () => {
  const dates = { arrival: day('2026-12-10'), today: day('2026-12-11') };

  it('is not confirmed, cancelled or made a no-show', () => {
    for (const current of ['in-house', 'checked-out'] as const) {
      expect(checkStatusChange(current, 'confirmed', dates)).toBe('not_allowed');
      expect(checkStatusChange(current, 'cancelled', dates)).toBe('not_allowed');
      expect(checkStatusChange(current, 'no-show', dates)).toBe('not_allowed');
    }
  });
});

describe('checking a guest in', () => {
  const stay = { arrival: day('2026-12-10'), departure: day('2026-12-12') };

  it('is allowed from the arrival date to the last night', () => {
    expect(checkCheckIn({ status: 'booked', ...stay }, day('2026-12-09'))).toBe('too_early');
    expect(checkCheckIn({ status: 'booked', ...stay }, day('2026-12-10'))).toBe('ok');
    // A day late: one night is left.
    expect(checkCheckIn({ status: 'confirmed', ...stay }, day('2026-12-11'))).toBe('ok');
    // No night is left from the departure date on.
    expect(checkCheckIn({ status: 'confirmed', ...stay }, day('2026-12-12'))).toBe('stay_ended');
  });

  it('is nothing to do for a guest in the house, and refused once the reservation is over', () => {
    expect(checkCheckIn({ status: 'in-house', ...stay }, day('2026-12-11'))).toBe('same');
    for (const status of ['checked-out', 'cancelled', 'no-show'] as const) {
      expect(checkCheckIn({ status, ...stay }, day('2026-12-10'))).toBe('not_allowed');
    }
  });
});

describe('how long a reservation keeps its room from others', () => {
  const stay = { arrival: day('2026-12-10'), departure: day('2026-12-12') };
  const nextNight = { arrival: day('2026-12-12'), departure: day('2026-12-13') };

  it('is to its departure, and for a guest still in the house through tonight', () => {
    const today = day('2026-12-12');
    expect(heldUntil({ status: 'confirmed', ...stay }, today)).toEqual(day('2026-12-12'));
    // Overstayed: the departure date has come and the guest has not left.
    expect(heldUntil({ status: 'in-house', ...stay }, today)).toEqual(day('2026-12-13'));
    expect(heldUntil({ status: 'in-house', ...stay }, day('2026-12-14'))).toEqual(
      day('2026-12-15'),
    );
    // In the house with nights still to come: the departure, as booked.
    expect(heldUntil({ status: 'in-house', ...stay }, day('2026-12-10'))).toEqual(
      day('2026-12-12'),
    );
  });

  it('leaves the night of departure to the next guest, unless the first has not left', () => {
    const today = day('2026-12-12');
    expect(blocksStay({ status: 'confirmed', ...stay }, nextNight, today)).toBe(false);
    expect(blocksStay({ status: 'in-house', ...stay }, nextNight, today)).toBe(true);
    // A stay that begins tomorrow is not kept out by a guest who should leave today.
    const fromTomorrow = { arrival: day('2026-12-13'), departure: day('2026-12-14') };
    expect(blocksStay({ status: 'in-house', ...stay }, fromTomorrow, today)).toBe(false);
  });

  it('counts a shared night, and nothing held by a reservation that is over', () => {
    const today = day('2026-12-09');
    const overlapping = { arrival: day('2026-12-11'), departure: day('2026-12-14') };
    expect(blocksStay({ status: 'booked', ...stay }, overlapping, today)).toBe(true);
    for (const status of ['checked-out', 'cancelled', 'no-show'] as const) {
      expect(blocksStay({ status, ...stay }, overlapping, today)).toBe(false);
    }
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
