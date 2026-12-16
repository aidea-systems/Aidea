import { type BusinessUnitId, localCalendarDateOf } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { nightsCharged } from '../domain/guest-bill.js';
import { type NightFigures, nightFigures } from '../domain/night-figures.js';
import { ROOM_STATUSES, type RoomStatus } from '../domain/room.js';
import { findBillSettings } from '../infrastructure/repositories/bill-repository.js';
import { listStaysTouching } from '../infrastructure/repositories/reservation-repository.js';
import { listRoomsOfUnit } from '../infrastructure/repositories/room-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import { readHousekeepingBoard } from './housekeeping.js';
import { readFrontDesk, readRoomBoard } from './read-rooms.js';

const DAY_MS = 86_400_000;

/** A hotel's day as its Today screen shows it (docs/modules/accommodation.md, "The hotel's day"). */
export type HotelToday = {
  /** The venue's own calendar date. */
  readonly today: Date;
  /** What is on the books for tonight. */
  readonly tonight: NightFigures;
  /** The night that ended this morning, as it was stayed. */
  readonly lastNight: NightFigures;
  readonly arrivals: { readonly arrived: number; readonly expected: number };
  readonly departures: { readonly departed: number; readonly due: number };
  readonly inHouse: { readonly guests: number; readonly rooms: number };
  /** Every active room by the status it shows, in `ROOM_STATUSES` order. */
  readonly roomsByStatus: readonly { readonly status: RoomStatus; readonly count: number }[];
  readonly housekeeping: {
    readonly pending: number;
    readonly inProgress: number;
    /** Finished today and not inspected yet. */
    readonly done: number;
    /** Inspected today. */
    readonly inspected: number;
    readonly total: number;
    /** Still to clean, with a guest due in today or earlier. */
    readonly priority: number;
  };
};

/**
 * The hotel's day for its Today screen. Stores nothing; built from the
 * front desk, the room board and the housekeeping board, and for last
 * night from the stays charged for it. `null` when the unit is not in
 * the caller's tenant. Tenant context required.
 */
export async function readHotelToday(
  tx: TenantTx,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
): Promise<HotelToday | null> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return null;
  const dateOf = (moment: Date) => localCalendarDateOf(moment, unit.timeZone);
  const desk = await readFrontDesk(tx, deps, businessUnitId);
  const board = await readRoomBoard(tx, deps, businessUnitId);
  const cleaning = await readHousekeepingBoard(tx, deps, businessUnitId);
  if (desk === null || board === null || cleaning === null) return null;
  const { today } = desk;
  const yesterday = new Date(today.getTime() - DAY_MS);

  // The room's rates, from the bill settings: what takes the VAT out of a night's prices.
  const settings = await findBillSettings(tx, businessUnitId);
  const roomClass =
    settings === null ? null : await deps.taxClasses.findTaxClass(tx, settings.roomTaxClassId);
  const roomRates =
    roomClass === null
      ? null
      : { vatRateBp: roomClass.vatRateBp, consumptionTaxRateBp: roomClass.consumptionTaxRateBp };

  // Tonight: guests in the house who stay, and arrivals still expected.
  const tonight = nightFigures({
    prices: [
      ...desk.inHouse
        .filter((entry) => entry.reservation.departure.getTime() > today.getTime())
        .map((entry) => entry.reservation.rate),
      ...desk.arrivals.map((entry) => entry.reservation.rate),
    ],
    available: board.rooms.filter((entry) => entry.status !== 'out-of-order').length,
    roomRates,
  });

  // Last night: the stays charged for it, out of the rooms not deactivated by then.
  const stays = await listStaysTouching(tx, businessUnitId, yesterday, yesterday);
  const rooms = await listRoomsOfUnit(tx, businessUnitId);
  const lastNight = nightFigures({
    prices: stays
      .filter((stay) =>
        nightsCharged(
          stay,
          today,
          stay.checkedOutAt === null ? null : dateOf(stay.checkedOutAt),
        ).some((night) => night.getTime() === yesterday.getTime()),
      )
      .map((stay) => stay.rate),
    available: rooms.filter(
      (room) =>
        room.deactivatedAt === null || dateOf(room.deactivatedAt).getTime() > yesterday.getTime(),
    ).length,
    roomRates,
  });

  const isToday = (moment: Date | null) =>
    moment !== null && dateOf(moment).getTime() === today.getTime();
  const tasks = cleaning.tasks;
  const open = tasks.filter(
    (entry) => entry.task.status === 'pending' || entry.task.status === 'in-progress',
  );
  const pending = tasks.filter((entry) => entry.task.status === 'pending').length;
  const inProgress = tasks.filter((entry) => entry.task.status === 'in-progress').length;
  const done = tasks.filter(
    (entry) => entry.task.status === 'done' && isToday(entry.task.completedAt),
  ).length;
  const inspected = tasks.filter(
    (entry) => entry.task.status === 'inspected' && isToday(entry.task.inspectedAt),
  ).length;

  return {
    today,
    tonight,
    lastNight,
    arrivals: { arrived: desk.checkedInToday, expected: desk.arrivals.length },
    departures: { departed: desk.checkedOutToday, due: desk.departures.length },
    inHouse: {
      guests: desk.inHouse.reduce(
        (sum, entry) => sum + entry.reservation.adults + entry.reservation.children,
        0,
      ),
      rooms: desk.inHouse.length,
    },
    roomsByStatus: ROOM_STATUSES.map((status) => ({
      status,
      count: board.rooms.filter((entry) => entry.status === status).length,
    })),
    housekeeping: {
      pending,
      inProgress,
      done,
      inspected,
      total: pending + inProgress + done + inspected,
      priority: open.filter((entry) => entry.priority).length,
    },
  };
}
