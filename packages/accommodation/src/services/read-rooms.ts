import {
  type BusinessUnitId,
  type Result,
  type RoomReservationId,
  err,
  localCalendarDateOf,
  ok,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { RatePlan } from '../domain/rate-plan.js';
import { RESERVATION_CHANNELS, holdsRoom } from '../domain/reservation.js';
import { type RoomBoardEntry, buildRoomBoard } from '../domain/room-board.js';
import type { RoomType } from '../domain/room-type.js';
import type { Room } from '../domain/room.js';
import { listActiveRatePlans } from '../infrastructure/repositories/rate-plan-repository.js';
import {
  findReservationById,
  listHoldsFrom,
} from '../infrastructure/repositories/reservation-repository.js';
import {
  findFreeRooms,
  findRoomById,
  listActiveRooms,
} from '../infrastructure/repositories/room-repository.js';
import { listActiveRoomTypes } from '../infrastructure/repositories/room-type-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import type { ReservationNotFoundError } from './change-reservation.js';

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
 * the reservation that holds it tonight and the next that will. Stores
 * nothing. `null` when the unit is not in the caller's tenant.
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
  return { today, rooms: buildRoomBoard(rooms, types, holds, today) };
}

/** A room a reservation could be in: the one it holds, or one that is free for its nights. */
export type RoomChoice = { readonly room: Room; readonly held: boolean };

/**
 * The rooms a reservation could be moved to, with the one it holds: the
 * active rooms of its type that are free for every night of its stay,
 * in door-number order. A reservation that holds no room has none.
 *
 * A reading, not a promise: a room listed here can be taken before the
 * move is made, and `changeReservationRoom` then says so.
 */
export async function readRoomChoices(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: RoomReservationId,
): Promise<Result<RoomChoice[], ReservationNotFoundError>> {
  const reservation = await findReservationById(tx, businessUnitId, id);
  if (reservation === null) return err({ kind: 'ReservationNotFound', id });
  if (!holdsRoom(reservation.status)) return ok([]);

  // Its own room is free as far as it is concerned, so it is in the
  // list when it is still active; an inactive one is added.
  const free = await findFreeRooms(tx, businessUnitId, reservation.roomTypeId, reservation, id);
  const choices = free.map((room) => ({ room, held: room.id === reservation.roomId }));
  if (!choices.some((choice) => choice.held)) {
    const held = await findRoomById(tx, businessUnitId, reservation.roomId);
    if (held !== null) choices.unshift({ room: held, held: true });
  }
  return ok(choices);
}
