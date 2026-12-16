import {
  type BasisPoints,
  type Money,
  type RatePlanId,
  add,
  isOk,
  multiply,
  splitTaxInclusive,
} from '@bi/core';
import { nightsCharged } from './guest-bill.js';
import { nightFigures } from './night-figures.js';
import type { ReservationStatus } from './reservation.js';

const DAY_MS = 86_400_000;
/** How many weeks of booking pace, starting with the week that holds today. */
export const PACE_WEEKS = 8;
/** Pickup counts reservations made this many days back, today included. */
export const PICKUP_DAYS = 7;
/** The periods the Revenue screen offers, in nights. */
export const REVENUE_PERIODS = [7, 28, 90] as const;
export type RevenuePeriod = (typeof REVENUE_PERIODS)[number];

/** A reservation as the revenue figures need it. Dates are calendar dates at UTC midnight, in the venue's own dates. */
export type RevenueStay = {
  readonly status: ReservationStatus;
  readonly arrival: Date;
  readonly departure: Date;
  /** The venue's date of the check-out, for a stay that ended. */
  readonly checkedOutOn: Date | null;
  /** The fixed price per night, VAT included. */
  readonly rate: Money;
  readonly channel: string;
  readonly ratePlanId: RatePlanId;
  /** The venue's date the reservation was made. */
  readonly bookedOn: Date;
};

export type RoomRates = {
  readonly vatRateBp: BasisPoints;
  readonly consumptionTaxRateBp: BasisPoints;
} | null;

/** Room nights sold, those there were, and their revenue without VAT (`null` when it cannot be said). */
export type NightTotals = {
  readonly roomsSold: number;
  readonly available: number;
  readonly roomRevenue: Money | null;
};

export type HotelRevenue = {
  readonly period: {
    readonly from: Date;
    readonly to: Date;
    readonly previousFrom: Date;
    readonly previousTo: Date;
  };
  /** Every night of the period, oldest first. */
  readonly nights: readonly (NightTotals & { readonly date: Date })[];
  readonly current: NightTotals;
  readonly previous: NightTotals;
  readonly pace: readonly {
    /** The Monday the week starts on. */
    readonly weekStart: Date;
    readonly onBooks: number;
    readonly capacity: number;
    readonly pickup: number;
    readonly roomRevenue: Money | null;
  }[];
  /** Reservations due to arrive in the period, by channel, most revenue first. */
  readonly channels: readonly {
    readonly channel: string;
    /** Due to arrive in the period. */
    readonly due: number;
    /** Of those, cancelled or no-show. */
    readonly lost: number;
    /** Of those, checked in. */
    readonly stays: number;
    readonly roomNights: number;
    readonly roomRevenue: Money | null;
  }[];
  /** Room nights of the period by rate plan, most nights first. */
  readonly ratePlans: readonly {
    readonly ratePlanId: RatePlanId;
    readonly roomNights: number;
    readonly roomRevenue: Money | null;
  }[];
};

const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY_MS);
const holdsRoom = (status: ReservationStatus) =>
  status === 'booked' || status === 'confirmed' || status === 'in-house';
const wasStayed = (status: ReservationStatus) => status === 'in-house' || status === 'checked-out';

/** The nights a stay was charged for, or `[]` for one that never was a stay. */
const stayedNights = (stay: RevenueStay, today: Date): Date[] =>
  wasStayed(stay.status) ? nightsCharged(stay, today, stay.checkedOutOn) : [];

/** The nights a reservation is booked for: arrival to the night before departure. */
function bookedNights(stay: RevenueStay): Date[] {
  const nights: Date[] = [];
  for (let night = stay.arrival.getTime(); night < stay.departure.getTime(); night += DAY_MS) {
    nights.push(new Date(night));
  }
  return nights;
}

/** Prices added up and split once with the room's rates; `null` without rates, prices, or one currency. */
function netOf(prices: readonly Money[], roomRates: RoomRates): Money | null {
  const first = prices[0];
  if (roomRates === null || first === undefined) return null;
  let total = money0(first);
  for (const price of prices) {
    const next = add(total, price);
    if (!isOk(next)) return null;
    total = next.value;
  }
  return splitTaxInclusive(total, roomRates).net;
}
const money0 = (like: Money): Money => ({ amount: 0n, currency: like.currency });

/** Nightly totals added up. Revenue only when every night that sold something has it, in one currency. */
function sumNights(nights: readonly NightTotals[]): NightTotals {
  let revenue: Money | null = null;
  let unknown = false;
  for (const night of nights) {
    if (night.roomsSold === 0) continue;
    if (night.roomRevenue === null) {
      unknown = true;
      continue;
    }
    if (revenue === null) {
      revenue = night.roomRevenue;
      continue;
    }
    const next = add(revenue, night.roomRevenue);
    if (!isOk(next)) unknown = true;
    else revenue = next.value;
  }
  return {
    roomsSold: nights.reduce((sum, night) => sum + night.roomsSold, 0),
    available: nights.reduce((sum, night) => sum + night.available, 0),
    roomRevenue: unknown ? null : revenue,
  };
}

/**
 * The hotel's revenue over a period of completed nights and the weeks
 * ahead (docs/modules/accommodation.md, "The hotel's revenue"). Pure.
 *
 * A night before today counts the stays charged for it; a night from
 * today on, every reservation that holds a room for it. Rooms count on
 * every night before their deactivation.
 */
export function buildHotelRevenue(input: {
  readonly today: Date;
  readonly nights: RevenuePeriod;
  readonly roomsDeactivatedOn: readonly (Date | null)[];
  readonly stays: readonly RevenueStay[];
  readonly roomRates: RoomRates;
}): HotelRevenue {
  const { today, nights, roomsDeactivatedOn, stays, roomRates } = input;
  const to = addDays(today, -1);
  const from = addDays(today, -nights);
  const previousTo = addDays(from, -1);
  const previousFrom = addDays(from, -nights);

  const availableOn = (night: Date) =>
    roomsDeactivatedOn.filter((on) => on === null || on.getTime() > night.getTime()).length;
  const nightsOf = (stay: RevenueStay) =>
    stayedNights(stay, today).concat(
      bookedNights(stay).filter((night) => night >= today && holdsRoom(stay.status)),
    );
  const sold = stays.map((stay) => ({
    stay,
    nights: new Set(nightsOf(stay).map((night) => night.getTime())),
  }));
  const nightOf = (date: Date): NightTotals => {
    const prices = sold
      .filter((entry) => entry.nights.has(date.getTime()))
      .map((entry) => entry.stay.rate);
    return nightFigures({ prices, available: availableOn(date), roomRates });
  };
  const range = (start: Date, end: Date) => {
    const dates: Date[] = [];
    for (let night = start; night.getTime() <= end.getTime(); night = addDays(night, 1))
      dates.push(night);
    return dates;
  };

  const current = range(from, to).map((date) => ({ date, ...nightOf(date) }));
  const previous = range(previousFrom, previousTo).map(nightOf);

  // Booking pace: Monday of the week that holds today, and the weeks after.
  const monday = addDays(today, -((today.getUTCDay() + 6) % 7));
  const pickupFrom = addDays(today, -(PICKUP_DAYS - 1));
  const pace = Array.from({ length: PACE_WEEKS }, (_, index) => {
    const weekStart = addDays(monday, index * 7);
    const week = range(weekStart, addDays(weekStart, 6)).map(nightOf);
    const totals = sumNights(week);
    const weekNights = range(weekStart, addDays(weekStart, 6)).map((night) => night.getTime());
    const pickup = stays
      .filter((stay) => stay.bookedOn.getTime() >= pickupFrom.getTime())
      .reduce(
        (sum, stay) =>
          sum + bookedNights(stay).filter((night) => weekNights.includes(night.getTime())).length,
        0,
      );
    return {
      weekStart,
      onBooks: totals.roomsSold,
      capacity: totals.available,
      pickup,
      roomRevenue: totals.roomRevenue,
    };
  });

  // Channels: the reservations due to arrive in the period.
  const due = stays.filter((stay) => stay.arrival >= from && stay.arrival <= to);
  const channels = [...new Set(due.map((stay) => stay.channel))].map((channel) => {
    const own = due.filter((stay) => stay.channel === channel);
    const staysOf = own.filter((stay) => wasStayed(stay.status));
    const counted = staysOf.map((stay) => ({ stay, nights: stayedNights(stay, today).length }));
    return {
      channel,
      due: own.length,
      lost: own.filter((stay) => stay.status === 'cancelled' || stay.status === 'no-show').length,
      stays: staysOf.length,
      roomNights: counted.reduce((sum, entry) => sum + entry.nights, 0),
      roomRevenue: netOf(
        counted
          .filter((entry) => entry.nights > 0)
          .map((entry) => multiply(entry.stay.rate, BigInt(entry.nights))),
        roomRates,
      ),
    };
  });
  channels.sort(
    (a, b) =>
      Number((b.roomRevenue?.amount ?? 0n) - (a.roomRevenue?.amount ?? 0n)) ||
      b.roomNights - a.roomNights ||
      a.channel.localeCompare(b.channel),
  );

  // Rate plans: the room nights of the period.
  const inPeriod = (night: Date) => night >= from && night <= to;
  const planNights = new Map<RatePlanId, Money[]>();
  for (const stay of stays) {
    for (const night of stayedNights(stay, today).filter(inPeriod)) {
      planNights.set(stay.ratePlanId, [...(planNights.get(stay.ratePlanId) ?? []), stay.rate]);
    }
  }
  const ratePlans = [...planNights.entries()]
    .map(([ratePlanId, prices]) => ({
      ratePlanId,
      roomNights: prices.length,
      roomRevenue: netOf(prices, roomRates),
    }))
    .sort((a, b) => b.roomNights - a.roomNights);

  return {
    period: { from, to, previousFrom, previousTo },
    nights: current,
    current: sumNights(current),
    previous: sumNights(previous),
    pace,
    channels,
    ratePlans,
  };
}
