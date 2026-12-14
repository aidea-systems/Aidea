import {
  type BusinessUnitId,
  type Result,
  type RoomId,
  type RoomReservationId,
  err,
  getCurrentTenantContext,
  isOk,
  localCalendarDateOf,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { type RoomBoardEntry, buildRoomBoard } from '../domain/room-board.js';
import { planRoomEvacuation } from '../domain/room-moves.js';
import type { Room, RoomHousekeepingStatus } from '../domain/room.js';
import {
  listHoldsFrom,
  lockBooking,
  writeReservationRoom,
} from '../infrastructure/repositories/reservation-repository.js';
import {
  findRoomById,
  listActiveRooms,
  writeRoomHousekeepingStatus,
  writeRoomOutOfOrder,
} from '../infrastructure/repositories/room-repository.js';
import { findRoomTypeById } from '../infrastructure/repositories/room-type-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import { roomCleanedByHand, roomNeedsCleaning } from './housekeeping-steps.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/** One room as the reception sees it, read inside the caller's transaction. */
export async function readRoomEntry(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  room: Room,
  today: Date,
): Promise<RoomBoardEntry> {
  const type = await findRoomTypeById(tx, businessUnitId, room.roomTypeId);
  if (type === null) throw new Error(`room ${room.id}: its type is missing`);
  const holds = await listHoldsFrom(tx, businessUnitId, today, room.id);
  const entry = buildRoomBoard([room], [type], holds)[0];
  if (entry === undefined) throw new Error('readRoomEntry: buildRoomBoard yielded nothing');
  return entry;
}

type RoomGateError =
  | BusinessUnitGateError
  | { kind: 'RoomNotFound'; id: RoomId }
  | { kind: 'RoomInactive'; id: RoomId };

/**
 * What every change to a room's state starts with: an active venue, the
 * venue's booking lock, and an active room of it.
 */
async function openRoom(
  tx: TenantTx,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
  roomId: RoomId,
): Promise<Result<{ room: Room; now: Date; today: Date }, RoomGateError>> {
  const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
  if (!isOk(gate)) return err(gate.error);
  await lockBooking(tx, businessUnitId);
  const room = await findRoomById(tx, businessUnitId, roomId);
  if (room === null) return err({ kind: 'RoomNotFound', id: roomId });
  if (!room.isActive) return err({ kind: 'RoomInactive', id: roomId });
  const now = deps.clock();
  return ok({ room, now, today: localCalendarDateOf(now, gate.value.timeZone) });
}

async function refreshed(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  roomId: RoomId,
  today: Date,
): Promise<RoomBoardEntry> {
  const room = await findRoomById(tx, businessUnitId, roomId);
  if (room === null) throw new Error(`room ${roomId} disappeared mid-transaction`);
  return readRoomEntry(tx, businessUnitId, room, today);
}

/** `RoomOutOfOrder`: a room that is out of order has no cleaning state to set; return it to service first. */
export type SetRoomHousekeepingStatusError =
  | RoomGateError
  | { kind: 'RoomOutOfOrder'; id: RoomId; number: string };

/**
 * Say how clean a room is: `clean`, `inspected` or `dirty`
 * (docs/modules/accommodation.md, "The state of a room"). Setting what
 * it already is changes nothing.
 *
 * This is how the reception says so by hand ("Mark as clean"). The
 * room's housekeeping task goes with it: `clean` finishes the task that
 * was still to do, `inspected` finishes and inspects it, `dirty` writes
 * one (ADR 0024, "Housekeeping: cleaning tasks"). Housekeeping's own
 * way is the task (`completeHousekeepingTask`).
 *
 * A room with a guest in it may be given a state too: it shows as
 * occupied whatever it is, and becomes `dirty` at check-out.
 *
 * Under the venue's booking lock: whether a guest can be checked into
 * a room is decided from this. Tenant context required.
 */
export async function setRoomHousekeepingStatus(
  db: Database,
  deps: AccommodationDeps,
  input: { businessUnitId: BusinessUnitId; roomId: RoomId; status: RoomHousekeepingStatus },
): Promise<Result<RoomBoardEntry, SetRoomHousekeepingStatusError>> {
  const { businessUnitId, roomId, status } = input;
  type Outcome = Result<RoomBoardEntry, SetRoomHousekeepingStatusError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const opened = await openRoom(tx, deps, businessUnitId, roomId);
    if (!isOk(opened)) return err(opened.error);
    const { room, now, today } = opened.value;
    if (room.outOfOrder !== null) {
      return err({ kind: 'RoomOutOfOrder', id: roomId, number: room.number });
    }
    if (room.housekeepingStatus !== status) {
      const ctx = getCurrentTenantContext();
      await writeRoomHousekeepingStatus(tx, roomId, status);
      // The room's task goes the same way, whoever takes it.
      if (status === 'dirty') {
        await roomNeedsCleaning(tx, ctx, { businessUnitId, roomId, reservationId: null });
      } else {
        await roomCleanedByHand(tx, ctx, roomId, status, now);
      }
    }
    return ok(await refreshed(tx, businessUnitId, roomId, today));
  });
}

/** A reservation that could not be moved out of a room, as much of it as says which one it is. */
export type StuckReservation = {
  readonly id: RoomReservationId;
  readonly number: number;
  readonly arrival: Date;
  readonly departure: Date;
};

/**
 *   - `RoomOccupied`: a guest is in the room. Move them first.
 *   - `RoomHoldsCannotMove`: reservations hold the room and no other
 *     room of its type is free for them. Nothing was changed.
 *     `reservations` are those in the way; the guest's name is left
 *     out on purpose, so that an error can be logged.
 */
export type SetRoomOutOfOrderError =
  | RoomGateError
  | { kind: 'RoomOccupied'; id: RoomId; number: string }
  | {
      kind: 'RoomHoldsCannotMove';
      id: RoomId;
      number: string;
      reservations: readonly StuckReservation[];
    };

/** The room as it now is, and the reservations that were moved out of it, each with its new room's number. */
export type RoomSetOutOfOrder = {
  readonly room: RoomBoardEntry;
  readonly moved: readonly { id: RoomReservationId; number: number; toRoomNumber: string }[];
};

/**
 * Take a room out of order (docs/modules/accommodation.md, "The state
 * of a room"). `reason` must be trimmed, 1 to
 * `ROOM_OUT_OF_ORDER_REASON_MAX_LENGTH` characters.
 *
 * Not while a guest is in it. **Every reservation that holds the room
 * is moved to another room of its type that is free for its nights, or
 * nothing happens at all**: a reservation always holds a room (ADR
 * 0024, decision 4), so the room cannot go while one would be left
 * without. The plan is worked out before anything is written.
 *
 * A room that is out of order already is returned as it is, with its
 * first reason.
 *
 * Under the venue's booking lock. Tenant context required.
 */
export async function setRoomOutOfOrder(
  db: Database,
  deps: AccommodationDeps,
  input: { businessUnitId: BusinessUnitId; roomId: RoomId; reason: string },
): Promise<Result<RoomSetOutOfOrder, SetRoomOutOfOrderError>> {
  const { businessUnitId, roomId, reason } = input;
  type Outcome = Result<RoomSetOutOfOrder, SetRoomOutOfOrderError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();
    const opened = await openRoom(tx, deps, businessUnitId, roomId);
    if (!isOk(opened)) return err(opened.error);
    const { room, now, today } = opened.value;
    if (room.outOfOrder !== null) {
      return ok({ room: await refreshed(tx, businessUnitId, roomId, today), moved: [] });
    }

    const holds = await listHoldsFrom(tx, businessUnitId, today);
    if (holds.some((r) => r.roomId === roomId && r.status === 'in-house')) {
      return err({ kind: 'RoomOccupied', id: roomId, number: room.number });
    }
    const ofType = (await listActiveRooms(tx, businessUnitId)).filter(
      (candidate) => candidate.roomTypeId === room.roomTypeId,
    );
    const plan = planRoomEvacuation({ roomId, rooms: ofType, holds, today });
    if (plan.stuck.length > 0) {
      return err({
        kind: 'RoomHoldsCannotMove',
        id: roomId,
        number: room.number,
        reservations: plan.stuck.map(({ id, number, arrival, departure }) => ({
          id,
          number,
          arrival,
          departure,
        })),
      });
    }

    // Each move goes to a room nothing holds for those nights as the
    // plan stood when it was made, so the exclusion constraint agrees
    // with every one of them in this order.
    for (const move of plan.moves) {
      await writeReservationRoom(tx, move.reservation.id, move.toRoom.id);
    }
    await writeRoomOutOfOrder(tx, roomId, { since: now, reason, by: ctx.userId });

    return ok({
      room: await refreshed(tx, businessUnitId, roomId, today),
      moved: plan.moves.map((move) => ({
        id: move.reservation.id,
        number: move.reservation.number,
        toRoomNumber: move.toRoom.number,
      })),
    });
  });
}

/**
 * Put a room back in service. It is `dirty` then: it needs a clean
 * before a guest can have it. A room that is in service already is
 * returned as it is.
 *
 * Under the venue's booking lock. Tenant context required.
 */
export async function returnRoomToService(
  db: Database,
  deps: AccommodationDeps,
  input: { businessUnitId: BusinessUnitId; roomId: RoomId },
): Promise<Result<RoomBoardEntry, RoomGateError>> {
  const { businessUnitId, roomId } = input;
  type Outcome = Result<RoomBoardEntry, RoomGateError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const opened = await openRoom(tx, deps, businessUnitId, roomId);
    if (!isOk(opened)) return err(opened.error);
    const { room, today } = opened.value;
    if (room.outOfOrder !== null) {
      await writeRoomOutOfOrder(tx, roomId, null);
      // It comes back dirty, so it has a clean to do.
      await roomNeedsCleaning(tx, getCurrentTenantContext(), {
        businessUnitId,
        roomId,
        reservationId: null,
      });
    }
    return ok(await refreshed(tx, businessUnitId, roomId, today));
  });
}
