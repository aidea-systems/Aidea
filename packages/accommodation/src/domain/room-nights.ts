import { nightsCharged } from './guest-bill.js';
import type { Reservation } from './reservation.js';

const DAY_MS = 86_400_000;

/** Room nights of a venue over a range of nights: those stayed and those there were to sell. */
export type RoomNights = {
  readonly stayed: number;
  readonly available: number;
};

/** What counting a venue's room nights needs. Every date is a calendar date at UTC midnight. */
export type RoomNightsInput = {
  /** The first night of the range. */
  readonly from: Date;
  /** The last night of the range, included. */
  readonly to: Date;
  /** The venue's own date: a guest in the house has stayed up to tonight. */
  readonly today: Date;
  /** One entry per room of the venue: the venue's date it was deactivated, or `null` while it is in use. */
  readonly roomsDeactivatedOn: readonly (Date | null)[];
  /** The stays that were checked in: in the house, or checked out on the venue's date given. */
  readonly stays: readonly {
    readonly reservation: Pick<Reservation, 'status' | 'arrival' | 'departure'>;
    readonly checkedOutOn: Date | null;
  }[];
};

/**
 * How many room nights of a range were stayed, and how many there were
 * to sell (docs/modules/accommodation.md, "Room nights"). Pure.
 *
 * **Stayed** are the nights a stay is charged for (`nightsCharged`), so
 * a guest who leaves early counts the nights they stayed and a guest in
 * the house counts up to tonight. A cancellation and a no-show never
 * were stays and count nothing.
 *
 * **Available** are, for every night, the rooms not deactivated by
 * then. When a room was out of order is not recorded, so it is not
 * taken off; nor is the day a room was created, because a hotel's rooms
 * are set up once, when it starts to use the system.
 */
export function countRoomNights(input: RoomNightsInput): RoomNights {
  const from = input.from.getTime();
  const to = input.to.getTime();
  let available = 0;
  for (let night = from; night <= to; night += DAY_MS) {
    available += input.roomsDeactivatedOn.filter(
      (on) => on === null || on.getTime() > night,
    ).length;
  }
  let stayed = 0;
  for (const stay of input.stays) {
    stayed += nightsCharged(stay.reservation, input.today, stay.checkedOutOn).filter(
      (night) => night.getTime() >= from && night.getTime() <= to,
    ).length;
  }
  return { stayed, available };
}
