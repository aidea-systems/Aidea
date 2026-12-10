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
  type ReservationStatusChange,
  checkStatusChange,
  holdsRoom,
  metadataWithStatusEvent,
} from '../domain/reservation.js';
import {
  type ReservationDetails,
  findReservationDetails,
  lockBooking,
  lockReservationById,
  writeReservationRoom,
  writeReservationStatus,
} from '../infrastructure/repositories/reservation-repository.js';
import { findFreeRooms, findRoomById } from '../infrastructure/repositories/room-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

export type ReservationNotFoundError = { kind: 'ReservationNotFound'; id: RoomReservationId };

/**
 * Why a reservation's status was not changed.
 *
 *   - `StatusChangeNotAllowed`: `cancelled` and `no-show` are final, and
 *     a confirmed reservation is not confirmed again from another
 *     status. `status` is the one it has.
 *   - `TooEarlyForNoShow`: the guest is not due before `arrival`;
 *     `today` is the venue's own calendar date.
 */
export type ChangeReservationStatusError =
  | BusinessUnitGateError
  | ReservationNotFoundError
  | { kind: 'StatusChangeNotAllowed'; id: RoomReservationId; status: ReservationStatus }
  | { kind: 'TooEarlyForNoShow'; id: RoomReservationId; arrival: Date; today: Date };

/**
 * Confirm a reservation, cancel it, or mark its guest a no-show
 * (docs/modules/accommodation.md, "Lifecycle"). `note` must be trimmed
 * and at most `RESERVATION_NOTE_MAX_LENGTH` characters.
 *
 * Cancelling and marking a no-show free the room for others from that
 * moment: the exclusion constraint looks only at reservations that hold
 * their room. Both are final.
 *
 * Setting the status a reservation already has changes nothing and
 * records nothing. Every real change is added to its history with the
 * signed-in user and the note.
 *
 * Tenant context required.
 */
export async function changeReservationStatus(
  db: Database,
  deps: AccommodationDeps,
  input: {
    businessUnitId: BusinessUnitId;
    id: RoomReservationId;
    status: ReservationStatusChange;
    note?: string;
  },
): Promise<Result<ReservationDetails, ChangeReservationStatusError>> {
  const { businessUnitId, id, status } = input;
  type Outcome = Result<ReservationDetails, ChangeReservationStatusError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);

    // The row is locked: two changes of one reservation happen in turn.
    const current = await lockReservationById(tx, businessUnitId, id);
    if (current === null) return err({ kind: 'ReservationNotFound', id });

    const now = deps.clock();
    const today = localCalendarDateOf(now, gate.value.timeZone);
    const verdict = checkStatusChange(current.status, status, { arrival: current.arrival, today });
    if (verdict === 'not_allowed') {
      return err({ kind: 'StatusChangeNotAllowed', id, status: current.status });
    }
    if (verdict === 'too_early') {
      return err({ kind: 'TooEarlyForNoShow', id, arrival: current.arrival, today });
    }
    if (verdict === 'ok') {
      await writeReservationStatus(
        tx,
        id,
        status,
        metadataWithStatusEvent(current.metadata, {
          status,
          at: now.toISOString(),
          by: ctx.userId,
          note: input.note ?? null,
        }),
      );
    }

    const details = await findReservationDetails(tx, businessUnitId, id);
    if (details === null) throw new Error(`reservation ${id} disappeared mid-transaction`);
    return ok(details);
  });
}

/**
 * Why a reservation was not moved to another room.
 *
 *   - `ReservationHoldsNoRoom`: it is cancelled or a no-show.
 *   - `RoomNotOfType`: a reservation is moved within its room type.
 *   - `RoomNotFree`: the room is held for one of the nights.
 */
export type ChangeReservationRoomError =
  | BusinessUnitGateError
  | ReservationNotFoundError
  | { kind: 'ReservationHoldsNoRoom'; id: RoomReservationId; status: ReservationStatus }
  | { kind: 'RoomNotFound'; id: RoomId }
  | { kind: 'RoomNotOfType'; id: RoomId; roomTypeId: RoomTypeId }
  | { kind: 'RoomInactive'; id: RoomId }
  | { kind: 'RoomNotFree'; id: RoomId };

/**
 * Move a reservation to another room of its type that is active and
 * free for every night of the stay (docs/modules/accommodation.md,
 * "Changing the room"). Under the venue's booking lock, like making a
 * reservation. Moving it to the room it already holds changes nothing.
 *
 * Tenant context required.
 */
export async function changeReservationRoom(
  db: Database,
  deps: Pick<AccommodationDeps, 'businessUnits'>,
  input: { businessUnitId: BusinessUnitId; id: RoomReservationId; roomId: RoomId },
): Promise<Result<ReservationDetails, ChangeReservationRoomError>> {
  const { businessUnitId, id, roomId } = input;
  type Outcome = Result<ReservationDetails, ChangeReservationRoomError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);

    await lockBooking(tx, businessUnitId);
    const current = await lockReservationById(tx, businessUnitId, id);
    if (current === null) return err({ kind: 'ReservationNotFound', id });
    if (!holdsRoom(current.status)) {
      return err({ kind: 'ReservationHoldsNoRoom', id, status: current.status });
    }

    if (current.roomId !== roomId) {
      const room = await findRoomById(tx, businessUnitId, roomId);
      if (room === null) return err({ kind: 'RoomNotFound', id: roomId });
      if (room.roomTypeId !== current.roomTypeId) {
        return err({ kind: 'RoomNotOfType', id: roomId, roomTypeId: current.roomTypeId });
      }
      if (!room.isActive) return err({ kind: 'RoomInactive', id: roomId });
      const free = await findFreeRooms(tx, businessUnitId, current.roomTypeId, current, id);
      if (!free.some((candidate) => candidate.id === roomId)) {
        return err({ kind: 'RoomNotFree', id: roomId });
      }
      await writeReservationRoom(tx, id, roomId);
    }

    const details = await findReservationDetails(tx, businessUnitId, id);
    if (details === null) throw new Error(`reservation ${id} disappeared mid-transaction`);
    return ok(details);
  });
}
