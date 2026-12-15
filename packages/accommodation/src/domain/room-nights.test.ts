import { describe, expect, it } from 'vitest';
import { countRoomNights } from './room-nights.js';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const stay = (
  status: 'in-house' | 'checked-out' | 'cancelled' | 'no-show',
  arrival: string,
  departure: string,
  checkedOutOn: string | null = null,
) => ({
  reservation: { status, arrival: day(arrival), departure: day(departure) },
  checkedOutOn: checkedOutOn === null ? null : day(checkedOutOn),
});

describe('countRoomNights', () => {
  const range = { from: day('2026-12-01'), to: day('2026-12-10'), today: day('2026-12-15') };

  it('counts the nights stayed inside the range, and none of a stay that never was', () => {
    const counted = countRoomNights({
      ...range,
      roomsDeactivatedOn: [null, null],
      stays: [
        // Two nights before the range and two inside it.
        stay('checked-out', '2026-11-29', '2026-12-03', '2026-12-03'),
        // Left a night early: the nights stayed, not the nights booked.
        stay('checked-out', '2026-12-05', '2026-12-09', '2026-12-08'),
        // Still in the house: every night from arrival, to the end of the range.
        stay('in-house', '2026-12-09', '2026-12-20'),
        stay('cancelled', '2026-12-02', '2026-12-04'),
        stay('no-show', '2026-12-02', '2026-12-04'),
      ],
    });
    expect(counted).toEqual({ stayed: 2 + 3 + 2, available: 20 });
  });

  it('takes a room off from the night it was deactivated', () => {
    const counted = countRoomNights({
      ...range,
      roomsDeactivatedOn: [null, day('2026-12-06'), day('2026-11-01')],
      stays: [],
    });
    // Ten nights of the first room, five of the second (1st to 5th), none of the third.
    expect(counted).toEqual({ stayed: 0, available: 15 });
  });

  it('counts a guest in the house up to tonight, and no further', () => {
    const counted = countRoomNights({
      from: day('2026-12-10'),
      to: day('2026-12-20'),
      today: day('2026-12-12'),
      roomsDeactivatedOn: [null],
      stays: [stay('in-house', '2026-12-10', '2026-12-18')],
    });
    expect(counted.stayed).toBe(3);
  });
});
