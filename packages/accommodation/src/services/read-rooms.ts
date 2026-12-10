import {
  type BusinessUnitId,
  type Result,
  type RoomId,
  type RoomReservationId,
  err,
  localCalendarDateOf,
  ok,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { RatePlan } from '../domain/rate-plan.js';
import { RESERVATION_CHANNELS, type Reservation, holdsRoom } from '../domain/reservation.js';
import { type RoomBoardEntry, buildRoomBoard } from '../domain/room-board.js';
import type { RoomType } from '../domain/room-type.js';
import { type Room, type RoomStatus, isRoomReady, roomStatusOf } from '../domain/room.js';
import { listActiveRatePlans } from '../infrastructure/repositories/rate-plan-repository.js';
import {
  type ReservationDetails,
  findReservationById,
  listFrontDesk,
  listHoldsFrom,
  listStayMomentsSince,
  listStaysOfRoom,
} from '../infrastructure/repositories/reservation-repository.js';
import {
  findFreeRooms,
  findRoomById,
  listActiveRooms,
} from '../infrastructure/repositories/room-repository.js';
import { listActiveRoomTypes } from '../infrastructure/repositories/room-type-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import type { ReservationNotFoundError } from './change-reservation.js';
import { readRoomEntry } from './room-state.js';

/** What the form that makes a reservation chooses from. */
export type BookingOptions = {
  readonly roomTypes: readonly RoomType[];
  readonly ratePlans: readonly RatePlan[];
  /** Labels on offer for where a reservation came from. Nothing is connected to any of them. */
  readonly channels: readonly string[];
};

/** The active room types and rate plans of a business unit, in the order to show them. */
export async function readBookingOptions(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<BookingOptions> {
  return {
    roomTypes: await listActiveRoomTypes(tx, businessUnitId),
    ratePlans: await listActiveRatePlans(tx, businessUnitId),
    channels: RESERVATION_CHANNELS,
  };
}

/** The rooms as the reception sees them, with the venue's own calendar date they are read for. */
export type RoomBoard = {
  readonly today: Date;
  readonly rooms: readonly RoomBoardEntry[];
};

/**
 * Every active room of a business unit in door-number order, each with
 * its status, the guest in it and the next reservation due into it.
 * Stores nothing. `null` when the unit is not in the caller's tenant.
 */
export async function readRoomBoard(
  tx: TenantTx,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
): Promise<RoomBoard | null> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return null;
  const today = localCalendarDateOf(deps.clock(), unit.timeZone);
  const rooms = await listActiveRooms(tx, businessUnitId);
  // A type with an active room cannot be deactivated, so the active
  // types are the types of every active room.
  const types = await listActiveRoomTypes(tx, businessUnitId);
  const holds = await listHoldsFrom(tx, businessUnitId, today);
  return { today, rooms: buildRoomBoard(rooms, types, holds) };
}

/** How far ahead a room's own page looks for stays, and how many it lists. */
const ROOM_STAYS_DAYS_AHEAD = 14;
const ROOM_STAYS_LIMIT = 8;
const DAY_MS = 24 * 60 * 60 * 1000;

/** One room as the reception sees it, with its recent and coming stays, newest first. */
export type RoomWithStays = {
  readonly today: Date;
  readonly entry: RoomBoardEntry;
  readonly stays: readonly Reservation[];
};

/**
 * One room of a business unit, active or not, with the stays it had
 * and the ones that arrive within two weeks. `null` when the unit or
 * the room is not there.
 */
export async function readRoom(
  tx: TenantTx,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
  roomId: RoomId,
): Promise<RoomWithStays | null> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return null;
  const room = await findRoomById(tx, businessUnitId, roomId);
  if (room === null) return null;
  const today = localCalendarDateOf(deps.clock(), unit.timeZone);
  return {
    today,
    entry: await readRoomEntry(tx, businessUnitId, room, today),
    stays: await listStaysOfRoom(
      tx,
      businessUnitId,
      roomId,
      new Date(today.getTime() + ROOM_STAYS_DAYS_AHEAD * DAY_MS),
      ROOM_STAYS_LIMIT,
    ),
  };
}

/**
 * A room a reservation could be in: the one it holds, or one that is
 * free for its nights. `status` is what the room shows now, and `ready`
 * whether a guest could go into it now.
 */
export type RoomChoice = {
  readonly room: Room;
  readonly held: boolean;
  readonly status: RoomStatus;
  readonly ready: boolean;
};

/**
 * The rooms a reservation could be moved or checked in to, with the one
 * it holds first: the active rooms of its type that are in service and
 * free for every night of its stay, in door-number order. A
 * reservation that holds no room has none.
 *
 * A reading, not a promise: a room listed here can be taken or dirtied
 * before the move is made, and the operation then says so.
 */
export async function readRoomChoices(
  tx: TenantTx,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
  id: RoomReservationId,
): Promise<Result<RoomChoice[], ReservationNotFoundError>> {
  const reservation = await findReservationById(tx, businessUnitId, id);
  if (reservation === null) return err({ kind: 'ReservationNotFound', id });
  if (!holdsRoom(reservation.status)) return ok([]);
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return err({ kind: 'ReservationNotFound', id });
  const today = localCalendarDateOf(deps.clock(), unit.timeZone);

  // Its own room is free as far as it is concerned, so it is in the
  // list when it can still be chosen; otherwise it is added, so that
  // the screen can say what is wrong with it.
  const rooms = await findFreeRooms(
    tx,
    businessUnitId,
    reservation.roomTypeId,
    reservation,
    today,
    id,
  );
  if (!rooms.some((room) => room.id === reservation.roomId)) {
    const held = await findRoomById(tx, businessUnitId, reservation.roomId);
    if (held !== null) rooms.unshift(held);
  }
  const occupied = new Set(
    (await listHoldsFrom(tx, businessUnitId, today))
      // The reservation's own guest does not make its own room "occupied" for it.
      .filter((r) => r.status === 'in-house' && r.id !== id)
      .map((r) => r.roomId),
  );
  const choices = rooms.map((room): RoomChoice => {
    const status = roomStatusOf(room, occupied.has(room.id));
    return { room, held: room.id === reservation.roomId, status, ready: isRoomReady(status) };
  });
  return ok(choices.sort((a, b) => Number(b.held) - Number(a.held)));
}

/** The front desk of one day (docs/modules/accommodation.md, "The front desk"). */
export type FrontDesk = {
  /** The venue's own calendar date. */
  readonly today: Date;
  /** Due and not come: booked or confirmed, arrival today or earlier, a night still left. */
  readonly arrivals: readonly ReservationDetails[];
  /** Everyone in the house, by room. */
  readonly inHouse: readonly ReservationDetails[];
  /** In the house and due out: departure today or earlier. */
  readonly departures: readonly ReservationDetails[];
  /** How many guests were checked in, and out, on this calendar date. */
  readonly checkedInToday: number;
  readonly checkedOutToday: number;
  /** Active rooms, by the status each shows. */
  readonly rooms: { total: number; ready: number; occupied: number; outOfOrder: number };
};

/**
 * What the reception looks at through the day. Stores nothing. `null`
 * when the unit is not in the caller's tenant.
 */
export async function readFrontDesk(
  tx: TenantTx,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
): Promise<FrontDesk | null> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return null;
  const now = deps.clock();
  const today = localCalendarDateOf(now, unit.timeZone);
  const isToday = (moment: Date | null): boolean =>
    moment !== null && localCalendarDateOf(moment, unit.timeZone).getTime() === today.getTime();

  const listed = await listFrontDesk(tx, businessUnitId, today);
  const inHouse = listed.filter((entry) => entry.reservation.status === 'in-house');
  // No zone is more than a day from UTC, so two days back holds every moment of the venue's today.
  const moments = await listStayMomentsSince(
    tx,
    businessUnitId,
    new Date(now.getTime() - 2 * DAY_MS),
  );
  const board = await readRoomBoard(tx, deps, businessUnitId);
  const rooms = board?.rooms ?? [];

  return {
    today,
    arrivals: listed
      .filter((entry) => entry.reservation.status !== 'in-house')
      .sort(
        (a, b) =>
          a.reservation.arrival.getTime() - b.reservation.arrival.getTime() ||
          a.reservation.number - b.reservation.number,
      ),
    inHouse,
    departures: inHouse.filter((entry) => entry.reservation.departure.getTime() <= today.getTime()),
    checkedInToday: moments.filter((m) => isToday(m.checkedInAt)).length,
    checkedOutToday: moments.filter((m) => isToday(m.checkedOutAt)).length,
    rooms: {
      total: rooms.length,
      ready: rooms.filter((entry) => isRoomReady(entry.status)).length,
      occupied: rooms.filter((entry) => entry.status === 'occupied').length,
      outOfOrder: rooms.filter((entry) => entry.status === 'out-of-order').length,
    },
  };
}
