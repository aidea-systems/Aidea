import { describe, expect, it } from 'vitest';
import {
  type ReservationChangeEvent,
  blocksStay,
  calendarDateText,
  changeHistoryOf,
  checkCheckIn,
  checkDateChange,
  checkStatusChange,
  formatReservationCode,
  heldUntil,
  holdsRoom,
  isCalendarDate,
  isExpected,
  metadataWithChangeEvent,
  metadataWithStatusEvent,
  nightsOf,
  parseReservationStatus,
  reservationNumberIn,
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

describe('changing a reservation’s dates', () => {
  // Booked from the 22nd to the 24th; today is the 21st unless said otherwise.
  const stay = { arrival: day('2026-12-22'), departure: day('2026-12-24') };
  const today = day('2026-12-21');
  const booked = { status: 'confirmed' as const, ...stay };
  // In the house since the 19th, due out on the 22nd.
  const inHouse = {
    status: 'in-house' as const,
    arrival: day('2026-12-19'),
    departure: day('2026-12-22'),
  };

  it('moves a reservation that has not arrived, either date or both', () => {
    expect(checkDateChange(booked, { departure: day('2026-12-26') }, today)).toEqual({
      kind: 'ok',
      arrival: stay.arrival,
      departure: day('2026-12-26'),
    });
    expect(
      checkDateChange(booked, { arrival: day('2026-12-28'), departure: day('2026-12-30') }, today),
    ).toEqual({ kind: 'ok', arrival: day('2026-12-28'), departure: day('2026-12-30') });
    // To today itself: a guest who comes a day early.
    expect(checkDateChange(booked, { arrival: today }, today).kind).toBe('ok');
  });

  it('does nothing for the dates it already has', () => {
    expect(checkDateChange(booked, {}, today)).toEqual({ kind: 'same' });
    expect(checkDateChange(booked, { ...stay }, today)).toEqual({ kind: 'same' });
    expect(checkDateChange(inHouse, { departure: inHouse.departure }, today)).toEqual({
      kind: 'same',
    });
  });

  it('keeps a stay at one night at least and a year at most', () => {
    expect(checkDateChange(booked, { departure: stay.arrival }, today)).toEqual({
      kind: 'invalid_dates',
      reason: 'departure_not_after_arrival',
    });
    expect(checkDateChange(booked, { arrival: day('2026-12-25') }, today)).toEqual({
      kind: 'invalid_dates',
      reason: 'departure_not_after_arrival',
    });
    expect(checkDateChange(booked, { departure: day('2027-12-23') }, today)).toEqual({
      kind: 'invalid_dates',
      reason: 'too_long',
    });
    expect(checkDateChange(booked, { departure: day('2027-12-22') }, today).kind).toBe('ok');
    expect(
      checkDateChange(booked, { departure: new Date('2026-12-26T10:00:00.000Z') }, today),
    ).toEqual({ kind: 'invalid_dates', reason: 'not_calendar_dates' });
  });

  it('takes no new arrival in the past, and leaves a passed one where it is', () => {
    expect(checkDateChange(booked, { arrival: day('2026-12-20') }, today)).toEqual({
      kind: 'arrival_in_the_past',
    });
    // A guest who was due on the 19th and has not come: the arrival stays, the departure may move.
    const late = {
      status: 'booked' as const,
      arrival: day('2026-12-19'),
      departure: day('2026-12-22'),
    };
    expect(checkDateChange(late, { departure: day('2026-12-23') }, today).kind).toBe('ok');
    // But a night must be left to stay.
    expect(checkDateChange(late, { departure: today }, today)).toEqual({
      kind: 'departure_in_the_past',
    });
    expect(checkDateChange(late, { departure: day('2026-12-20') }, today)).toEqual({
      kind: 'departure_in_the_past',
    });
  });

  it('lets a guest in the house stay longer or leave earlier, today at the earliest', () => {
    expect(checkDateChange(inHouse, { departure: day('2026-12-25') }, today).kind).toBe('ok');
    // Leaving today, a day early.
    expect(checkDateChange(inHouse, { departure: today }, today)).toEqual({
      kind: 'ok',
      arrival: inHouse.arrival,
      departure: today,
    });
    expect(checkDateChange(inHouse, { departure: day('2026-12-20') }, today)).toEqual({
      kind: 'departure_in_the_past',
    });
    // A guest past the departure date is brought up to date.
    expect(checkDateChange(inHouse, { departure: day('2026-12-24') }, day('2026-12-23')).kind).toBe(
      'ok',
    );
    // Checked in today: one night at least.
    const arrivedToday = {
      status: 'in-house' as const,
      arrival: today,
      departure: day('2026-12-23'),
    };
    expect(checkDateChange(arrivedToday, { departure: today }, today)).toEqual({
      kind: 'invalid_dates',
      reason: 'departure_not_after_arrival',
    });
  });

  it('never moves the arrival of a guest in the house', () => {
    expect(checkDateChange(inHouse, { arrival: day('2026-12-20') }, today)).toEqual({
      kind: 'arrival_fixed',
    });
    expect(
      checkDateChange(inHouse, { arrival: day('2026-12-22'), departure: day('2026-12-25') }, today),
    ).toEqual({ kind: 'arrival_fixed' });
    // Naming the arrival it has is not a change.
    expect(
      checkDateChange(inHouse, { arrival: inHouse.arrival, departure: day('2026-12-25') }, today)
        .kind,
    ).toBe('ok');
  });

  it('changes nothing of a stay that is over, cancelled or never came', () => {
    for (const status of ['checked-out', 'cancelled', 'no-show'] as const) {
      expect(checkDateChange({ status, ...stay }, { departure: day('2026-12-26') }, today)).toEqual(
        {
          kind: 'not_changeable',
        },
      );
    }
  });

  it('writes a calendar date as the wire carries it', () => {
    expect(calendarDateText(day('2026-12-05'))).toBe('2026-12-05');
  });
});

describe('a reservation’s history of changes', () => {
  const moved: ReservationChangeEvent = {
    kind: 'dates',
    at: '2026-12-21T09:00:00.000Z',
    by: 'user-1',
    from: { arrival: '2026-12-19', departure: '2026-12-22', room: '204' },
    to: { arrival: '2026-12-19', departure: '2026-12-24', room: '204' },
  };
  const corrected: ReservationChangeEvent = {
    kind: 'guest',
    at: '2026-12-21T09:05:00.000Z',
    by: 'user-2',
    fields: ['guestName', 'adults'],
  };

  it('is empty when nothing was written, grows by one event, and leaves the statuses alone', () => {
    expect(changeHistoryOf({})).toEqual([]);
    const first = metadataWithChangeEvent({ status_history: [], other: 1 }, moved);
    expect(first).toEqual({ status_history: [], other: 1, change_history: [moved] });
    const second = metadataWithChangeEvent(first, corrected);
    expect(changeHistoryOf(second)).toEqual([moved, corrected]);
    // The input is not changed.
    expect(changeHistoryOf(first)).toHaveLength(1);
  });

  it('throws on anything the services did not write', () => {
    expect(() => changeHistoryOf({ change_history: 'x' })).toThrow(/not a list/);
    expect(() => changeHistoryOf({ change_history: [null] })).toThrow(/not an object/);
    expect(() => changeHistoryOf({ change_history: [{ kind: 'dates' }] })).toThrow(/malformed/);
    expect(() =>
      changeHistoryOf({ change_history: [{ ...moved, to: { arrival: '2026-12-19' } }] }),
    ).toThrow(/malformed/);
    expect(() =>
      changeHistoryOf({ change_history: [{ ...corrected, fields: ['guestName', 'rate'] }] }),
    ).toThrow(/malformed/);
    expect(() => changeHistoryOf({ change_history: [{ ...moved, kind: 'price' }] })).toThrow(
      /malformed/,
    );
  });
});

describe('the reservation number a search names', () => {
  it('reads a code as the screens write it, with or without its letter, dash and zeros', () => {
    for (const search of ['R-00369', 'r-369', 'R369', 'r 369', '369', '00369', ' 369 ']) {
      expect([search, reservationNumberIn(search)]).toEqual([search, 369]);
    }
  });

  it('names none for a name, a mixed word, nothing or zero', () => {
    for (const search of ['Ana', 'R-', '36a9', 'A369', '', '0', 'R-000', '3 69', '1234567890']) {
      expect([search, reservationNumberIn(search)]).toEqual([search, null]);
    }
  });
});
