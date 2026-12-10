import {
  type BusinessUnitId,
  type Result,
  type RoomId,
  type RoomTypeId,
  err,
  getCurrentTenantContext,
  isOk,
  localCalendarDateOf,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { Room, UpdatableRoomFields } from '../domain/room.js';
import {
  listHoldsFrom,
  lockBooking,
} from '../infrastructure/repositories/reservation-repository.js';
import {
  findRoomById,
  insertRoom,
  isRoomNumberUniqueViolation,
  updateRoomFields,
  writeRoomLifecycle,
} from '../infrastructure/repositories/room-repository.js';
import { findRoomTypeById } from '../infrastructure/repositories/room-type-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import { planLifecycleChange } from './lifecycle.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/**
 * The services for a venue's rooms (docs/modules/accommodation.md,
 * "Room"). Scoped to an active business unit of the caller's tenant.
 * Strings must arrive trimmed and within their limits.
 */

export type RoomTypeForRoomError =
  | { kind: 'RoomTypeNotFound'; id: RoomTypeId }
  | { kind: 'RoomTypeInactive'; id: RoomTypeId };

export type CreateRoomInput = {
  businessUnitId: BusinessUnitId;
  roomTypeId: RoomTypeId;
  number: string;
  floor: number;
  metadata?: Record<string, unknown>;
};

export type CreateRoomError =
  | BusinessUnitGateError
  | RoomTypeForRoomError
  | { kind: 'RoomNumberAlreadyExists'; number: string };

/**
 * Create a room of an active type. The number must be free in the unit
 * (ignoring letter case, counting deactivated rooms). The room can be
 * reserved at once.
 */
export async function createRoom(
  db: Database,
  deps: Pick<AccommodationDeps, 'businessUnits'>,
  input: CreateRoomInput,
): Promise<Result<Room, CreateRoomError>> {
  try {
    type Outcome = Result<Room, CreateRoomError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();
      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, input.businessUnitId);
      if (!isOk(unit)) return err(unit.error);

      // The type's deactivation takes this lock too.
      await lockBooking(tx, unit.value.id);
      const type = await findRoomTypeById(tx, unit.value.id, input.roomTypeId);
      if (type === null) return err({ kind: 'RoomTypeNotFound', id: input.roomTypeId });
      if (!type.isActive) return err({ kind: 'RoomTypeInactive', id: input.roomTypeId });

      return ok(
        await insertRoom(tx, {
          tenantId: ctx.tenantId,
          businessUnitId: unit.value.id,
          roomTypeId: type.id,
          number: input.number,
          floor: input.floor,
          metadata: input.metadata ?? {},
        }),
      );
    });
  } catch (e: unknown) {
    if (isRoomNumberUniqueViolation(e)) {
      return err({ kind: 'RoomNumberAlreadyExists', number: input.number });
    }
    throw e;
  }
}

export type UpdateRoomError =
  | BusinessUnitGateError
  | { kind: 'RoomNotFound'; id: RoomId }
  | { kind: 'CannotUpdateInactiveRoom'; id: RoomId }
  | { kind: 'RoomNumberAlreadyExists'; number: string };

/** Change a room's number, floor or metadata (ADR 0013). Its type cannot be changed. */
export async function updateRoom(
  db: Database,
  deps: Pick<AccommodationDeps, 'businessUnits'>,
  businessUnitId: BusinessUnitId,
  id: RoomId,
  fields: Partial<UpdatableRoomFields>,
): Promise<Result<Room, UpdateRoomError>> {
  try {
    type Outcome = Result<Room, UpdateRoomError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
      if (!isOk(unit)) return err(unit.error);

      const room = await findRoomById(tx, businessUnitId, id);
      if (room === null) return err({ kind: 'RoomNotFound', id });
      if (!room.isActive) return err({ kind: 'CannotUpdateInactiveRoom', id });

      await updateRoomFields(tx, id, fields);
      const refreshed = await findRoomById(tx, businessUnitId, id);
      if (refreshed === null) throw new Error(`updateRoom: ${id} disappeared mid-transaction`);
      return ok(refreshed);
    });
  } catch (e: unknown) {
    if (isRoomNumberUniqueViolation(e) && fields.number !== undefined) {
      return err({ kind: 'RoomNumberAlreadyExists', number: fields.number });
    }
    throw e;
  }
}

/**
 * `RoomIsHeld`: reservations still hold the room for a night that has
 * not passed. `reservations` is how many, `until` the last departure
 * among them. Move or cancel them first.
 */
export type RoomLifecycleError =
  | BusinessUnitGateError
  | { kind: 'RoomNotFound'; id: RoomId }
  | { kind: 'RoomIsHeld'; id: RoomId; reservations: number; until: Date }
  | { kind: 'RoomTypeInactive'; id: RoomTypeId };

async function changeRoomLifecycle(
  db: Database,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
  id: RoomId,
  event: 'deactivate' | 'reactivate',
  reason: string | undefined,
): Promise<Result<Room, RoomLifecycleError>> {
  type Outcome = Result<Room, RoomLifecycleError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(unit)) return err(unit.error);

    // The venue's booking lock: no reservation can take the room while
    // it is being taken out of use.
    await lockBooking(tx, businessUnitId);
    const current = await findRoomById(tx, businessUnitId, id);
    if (current === null) return err({ kind: 'RoomNotFound', id });

    const now = deps.clock();
    const plan = planLifecycleChange(current, event, reason, now);
    if (plan === null) return ok(current);

    if (plan.moves && event === 'deactivate') {
      const today = localCalendarDateOf(now, unit.value.timeZone);
      const holds = await listHoldsFrom(tx, businessUnitId, today, id);
      const last = holds.reduce<Date | null>(
        (latest, r) => (latest === null || r.departure > latest ? r.departure : latest),
        null,
      );
      if (last !== null) {
        return err({ kind: 'RoomIsHeld', id, reservations: holds.length, until: last });
      }
    }
    if (plan.moves && event === 'reactivate') {
      // An active room is of an active type, always.
      const type = await findRoomTypeById(tx, businessUnitId, current.roomTypeId);
      if (type === null) throw new Error(`room ${id}: its type is missing`);
      if (!type.isActive) return err({ kind: 'RoomTypeInactive', id: type.id });
    }
    await writeRoomLifecycle(tx, id, plan.isActive, plan.metadata);

    const refreshed = await findRoomById(tx, businessUnitId, id);
    if (refreshed === null) throw new Error(`room ${id} disappeared mid-transaction`);
    return ok(refreshed);
  });
}

/**
 * Take a room out of use. Refused while a reservation holds it for a
 * night that has not passed. Idempotent (ADR 0013).
 */
export function deactivateRoom(
  db: Database,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
  id: RoomId,
  reason?: string,
): Promise<Result<Room, RoomLifecycleError>> {
  return changeRoomLifecycle(db, deps, businessUnitId, id, 'deactivate', reason);
}

/** Put a room back into use. Its type must be active. Idempotent (ADR 0013). */
export function reactivateRoom(
  db: Database,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
  id: RoomId,
  reason?: string,
): Promise<Result<Room, RoomLifecycleError>> {
  return changeRoomLifecycle(db, deps, businessUnitId, id, 'reactivate', reason);
}
