import {
  type BusinessUnitId,
  type Result,
  type RoomId,
  type RoomReservationId,
  type RoomTypeId,
  err,
  getCurrentTenantContext,
  isOk,
  localCalendarDateOf,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type ReservationStatus,
  checkCheckIn,
  metadataWithStatusEvent,
} from '../domain/reservation.js';
import {
  type ReservationDetails,
  findReservationDetails,
  lockBooking,
  lockReservationById,
  writeCheckIn,
  writeCheckOut,
} from '../infrastructure/repositories/reservation-repository.js';
import {
  findFreeRooms,
  findRoomById,
  writeRoomHousekeepingStatus,
} from '../infrastructure/repositories/room-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import type { ReservationNotFoundError } from './change-reservation.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import { type RoomNotReadyError, whyRoomIsNotReady } from './room-steps.js';

/**
 * Why a guest was not checked in.
 *
 *   - `StatusChangeNotAllowed`: the reservation is cancelled, a no-show
 *     or over; or the guest is in the house already and another room
 *     was named, which is a move, not a check-in.
 *   - `TooEarlyForCheckIn`: the stay begins on `arrival`.
 *   - `StayHasEnded`: no night is left from `departure` on. A guest who
 *     never came is a no-show.
 *   - `RoomOutOfOrder`, `RoomOccupied`, `RoomNotReady`: a guest cannot
 *     go into the room now.
 *   - `RoomNotFree`: another room than the one held was named, and it
 *     is held for one of the nights.
 *
 * `today` is the venue's own calendar date.
 */
export type CheckInError =
  | BusinessUnitGateError
  | ReservationNotFoundError
  | { kind: 'StatusChangeNotAllowed'; id: RoomReservationId; status: ReservationStatus }
  | { kind: 'TooEarlyForCheckIn'; id: RoomReservationId; arrival: Date; today: Date }
  | { kind: 'StayHasEnded'; id: RoomReservationId; departure: Date; today: Date }
  | { kind: 'RoomNotFound'; id: RoomId }
  | { kind: 'RoomNotOfType'; id: RoomId; roomTypeId: RoomTypeId }
  | { kind: 'RoomInactive'; id: RoomId }
  | RoomNotReadyError
  | { kind: 'RoomNotFree'; id: RoomId };

/**
 * Check a guest in (docs/modules/accommodation.md, "Checking a guest
 * in"): the reservation becomes `in-house`, in the room it holds or in
 * another room of its type named here. `note` must be trimmed and at
 * most `RESERVATION_NOTE_MAX_LENGTH` characters.
 *
 * The room must be ready: clean or inspected, in service, with nobody
 * in it. Another room than the one held must also be free for the
 * stay, and the hold moves to it.
 *
 * A guest who is in the house already is returned as they are.
 *
 * **It records no identity document and reports nothing to anyone.**
 * Guest registration is a later slice (ADR 0024).
 *
 * Under the venue's booking lock. Tenant context required.
 */
export async function checkInGuest(
  db: Database,
  deps: AccommodationDeps,
  input: { businessUnitId: BusinessUnitId; id: RoomReservationId; roomId?: RoomId; note?: string },
): Promise<Result<ReservationDetails, CheckInError>> {
  const { businessUnitId, id } = input;
  type Outcome = Result<ReservationDetails, CheckInError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);

    await lockBooking(tx, businessUnitId);
    const current = await lockReservationById(tx, businessUnitId, id);
    if (current === null) return err({ kind: 'ReservationNotFound', id });

    const now = deps.clock();
    const today = localCalendarDateOf(now, gate.value.timeZone);
    const verdict = checkCheckIn(current, today);
    const roomId = input.roomId ?? current.roomId;
    if (verdict === 'not_allowed' || (verdict === 'same' && roomId !== current.roomId)) {
      return err({ kind: 'StatusChangeNotAllowed', id, status: current.status });
    }
    if (verdict === 'too_early') {
      return err({ kind: 'TooEarlyForCheckIn', id, arrival: current.arrival, today });
    }
    if (verdict === 'stay_ended') {
      return err({ kind: 'StayHasEnded', id, departure: current.departure, today });
    }

    if (verdict === 'ok') {
      const room = await findRoomById(tx, businessUnitId, roomId);
      if (room === null) return err({ kind: 'RoomNotFound', id: roomId });
      if (room.roomTypeId !== current.roomTypeId) {
        return err({ kind: 'RoomNotOfType', id: roomId, roomTypeId: current.roomTypeId });
      }
      if (!room.isActive) return err({ kind: 'RoomInactive', id: roomId });
      const notReady = await whyRoomIsNotReady(tx, businessUnitId, room);
      if (notReady !== null) return err(notReady);
      if (room.id !== current.roomId) {
        // The whole stay, as the exclusion constraint will ask.
        const free = await findFreeRooms(
          tx,
          businessUnitId,
          current.roomTypeId,
          current,
          today,
          id,
        );
        if (!free.some((candidate) => candidate.id === room.id)) {
          return err({ kind: 'RoomNotFree', id: room.id });
        }
      }
      await writeCheckIn(tx, id, {
        roomId: room.id,
        at: now,
        metadata: metadataWithStatusEvent(current.metadata, {
          status: 'in-house',
          at: now.toISOString(),
          by: ctx.userId,
          note: input.note ?? null,
        }),
      });
    }

    const details = await findReservationDetails(tx, businessUnitId, id);
    if (details === null) throw new Error(`reservation ${id} disappeared mid-transaction`);
    return ok(details);
  });
}

/**
 * Why a guest was not checked out: `StatusChangeNotAllowed` when the
 * guest is not in the house. `status` is the one the reservation has.
 */
export type CheckOutError =
  | BusinessUnitGateError
  | ReservationNotFoundError
  | { kind: 'StatusChangeNotAllowed'; id: RoomReservationId; status: ReservationStatus };

/**
 * Check a guest out (docs/modules/accommodation.md, "Checking a guest
 * out"): the reservation becomes `checked-out` and its room `dirty`.
 * `note` as for check-in.
 *
 * On any day. Before the departure date the room is free for others
 * from this moment; after it the guest had overstayed.
 *
 * A guest who is checked out already is returned as they are.
 *
 * **No bill is looked at.** The guest's bill is a later slice, and it
 * puts that check here (ADR 0024).
 *
 * Under the venue's booking lock, because it changes the state of a
 * room. Tenant context required.
 */
export async function checkOutGuest(
  db: Database,
  deps: AccommodationDeps,
  input: { businessUnitId: BusinessUnitId; id: RoomReservationId; note?: string },
): Promise<Result<ReservationDetails, CheckOutError>> {
  const { businessUnitId, id } = input;
  type Outcome = Result<ReservationDetails, CheckOutError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);

    await lockBooking(tx, businessUnitId);
    const current = await lockReservationById(tx, businessUnitId, id);
    if (current === null) return err({ kind: 'ReservationNotFound', id });

    if (current.status !== 'checked-out') {
      if (current.status !== 'in-house' || current.checkedInAt === null) {
        return err({ kind: 'StatusChangeNotAllowed', id, status: current.status });
      }
      // Two servers' clocks need not agree: a guest never leaves before they came.
      const now = deps.clock();
      const at = now.getTime() < current.checkedInAt.getTime() ? current.checkedInAt : now;
      await writeCheckOut(tx, id, {
        at,
        metadata: metadataWithStatusEvent(current.metadata, {
          status: 'checked-out',
          at: at.toISOString(),
          by: ctx.userId,
          note: input.note ?? null,
        }),
      });
      await writeRoomHousekeepingStatus(tx, current.roomId, 'dirty');
    }

    const details = await findReservationDetails(tx, businessUnitId, id);
    if (details === null) throw new Error(`reservation ${id} disappeared mid-transaction`);
    return ok(details);
  });
}
