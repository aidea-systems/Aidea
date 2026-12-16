import {
  type BasisPoints,
  type RatePlanId,
  money,
  parseBasisPoints,
  unsafeRatePlanId,
} from '@bi/core';
import { describe, expect, it } from 'vitest';
import { type RevenueStay, buildHotelRevenue } from './hotel-revenue.js';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const eur = (cents: bigint) => money(cents, 'EUR');
const bp = (value: number): BasisPoints => {
  const parsed = parseBasisPoints(value);
  if (parsed.kind !== 'ok') throw new Error('rate');
  return parsed.value;
};
const accommodation = { vatRateBp: bp(1300), consumptionTaxRateBp: bp(0) };
const flexible: RatePlanId = unsafeRatePlanId('00000000-0000-0000-0000-0000000000f1');
const nonRefundable: RatePlanId = unsafeRatePlanId('00000000-0000-0000-0000-0000000000f2');

const stay = (
  over: Partial<RevenueStay> & Pick<RevenueStay, 'status' | 'arrival' | 'departure'>,
): RevenueStay => ({
  checkedOutOn: null,
  rate: eur(11300n),
  channel: 'Direct website',
  ratePlanId: flexible,
  bookedOn: day('2026-11-01'),
  ...over,
});

// Wednesday 16 December 2026; two rooms. 113.00 a night is 100.00 without 13 % VAT.
const revenue = buildHotelRevenue({
  today: day('2026-12-16'),
  nights: 7,
  roomsDeactivatedOn: [null, null],
  roomRates: accommodation,
  stays: [
    // Stayed two nights of the period, booked long ago.
    stay({
      status: 'checked-out',
      arrival: day('2026-12-10'),
      departure: day('2026-12-12'),
      checkedOutOn: day('2026-12-12'),
    }),
    // In the house since last night, at 226.00, made two days ago.
    stay({
      status: 'in-house',
      arrival: day('2026-12-15'),
      departure: day('2026-12-18'),
      rate: eur(22600n),
      channel: 'Online travel agency',
      ratePlanId: nonRefundable,
      bookedOn: day('2026-12-14'),
    }),
    // Cancelled: never a stay.
    stay({
      status: 'cancelled',
      arrival: day('2026-12-11'),
      departure: day('2026-12-13'),
      channel: 'Online travel agency',
    }),
    // Due on Sunday, made yesterday.
    stay({
      status: 'confirmed',
      arrival: day('2026-12-20'),
      departure: day('2026-12-22'),
      bookedOn: day('2026-12-15'),
    }),
    // The period before: one night.
    stay({
      status: 'checked-out',
      arrival: day('2026-12-03'),
      departure: day('2026-12-04'),
      checkedOutOn: day('2026-12-04'),
    }),
  ],
});

describe('buildHotelRevenue', () => {
  it('counts the period’s nights as stayed, without VAT, against the period before', () => {
    expect(revenue.period).toEqual({
      from: day('2026-12-09'),
      to: day('2026-12-15'),
      previousFrom: day('2026-12-02'),
      previousTo: day('2026-12-08'),
    });
    expect(revenue.nights.map((night) => night.roomsSold)).toEqual([0, 1, 1, 0, 0, 0, 1]);
    expect(revenue.current).toEqual({ roomsSold: 3, available: 14, roomRevenue: eur(40000n) });
    expect(revenue.previous).toEqual({ roomsSold: 1, available: 14, roomRevenue: eur(10000n) });
  });

  it('puts the books and the pickup of the coming weeks Monday to Sunday', () => {
    const [thisWeek, nextWeek] = revenue.pace;
    // 15th stayed; 16th and 17th in the house; Sunday 20th due.
    expect(thisWeek).toEqual({
      weekStart: day('2026-12-14'),
      onBooks: 4,
      capacity: 14,
      pickup: 4,
      roomRevenue: eur(70000n),
    });
    expect(nextWeek).toMatchObject({ weekStart: day('2026-12-21'), onBooks: 1, pickup: 1 });
    expect(revenue.pace).toHaveLength(8);
  });

  it('gives each channel what arrived through it, and how much of it was lost', () => {
    expect(revenue.channels).toEqual([
      // Two nights charged so far (last night and tonight) at 226.00.
      {
        channel: 'Online travel agency',
        due: 2,
        lost: 1,
        stays: 1,
        roomNights: 2,
        roomRevenue: eur(40000n),
      },
      {
        channel: 'Direct website',
        due: 1,
        lost: 0,
        stays: 1,
        roomNights: 2,
        roomRevenue: eur(20000n),
      },
    ]);
  });

  it('gives each rate plan its room nights of the period', () => {
    expect(revenue.ratePlans).toEqual([
      { ratePlanId: flexible, roomNights: 2, roomRevenue: eur(20000n) },
      { ratePlanId: nonRefundable, roomNights: 1, roomRevenue: eur(20000n) },
    ]);
  });

  it('has the counts and no revenue without the room’s rates', () => {
    const blind = buildHotelRevenue({
      today: day('2026-12-16'),
      nights: 7,
      roomsDeactivatedOn: [null],
      roomRates: null,
      stays: [
        stay({
          status: 'checked-out',
          arrival: day('2026-12-10'),
          departure: day('2026-12-11'),
          checkedOutOn: day('2026-12-11'),
        }),
      ],
    });
    expect(blind.current).toEqual({ roomsSold: 1, available: 7, roomRevenue: null });
  });
});
