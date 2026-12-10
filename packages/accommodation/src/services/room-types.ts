import {
  type BusinessUnitId,
  type Money,
  type Result,
  type RoomTypeId,
  err,
  getCurrentTenantContext,
  isNegative,
  isOk,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { RoomType, UpdatableRoomTypeFields } from '../domain/room-type.js';
import { lockBooking } from '../infrastructure/repositories/reservation-repository.js';
import { countActiveRoomsOfType } from '../infrastructure/repositories/room-repository.js';
import {
  findRoomTypeById,
  insertRoomType,
  isRoomTypeNameUniqueViolation,
  updateRoomTypeFields,
  writeRoomTypeLifecycle,
} from '../infrastructure/repositories/room-type-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import { planLifecycleChange } from './lifecycle.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/**
 * The services for a venue's room types (docs/modules/accommodation.md,
 * "RoomType"). Every one requires an active business unit of the
 * caller's tenant and is scoped to it: a type of another unit is not
 * found.
 *
 * Strings must arrive trimmed and within their limits and numbers
 * within their ranges; the HTTP layer sees to that. Anything else fails
 * a CHECK of the database and throws.
 */

/** `rate` is the price of one night for the room, VAT included. */
export type CreateRoomTypeInput = {
  businessUnitId: BusinessUnitId;
  name: string;
  capacity: number;
  rate: Money;
  sortOrder?: number;
  metadata?: Record<string, unknown>;
};

export type CreateRoomTypeError =
  | BusinessUnitGateError
  | { kind: 'NegativeRate' }
  | { kind: 'RoomTypeNameAlreadyExists'; name: string };

/** Create a room type. The name must be free in the unit; the price may be zero, never negative. */
export async function createRoomType(
  db: Database,
  deps: Pick<AccommodationDeps, 'businessUnits'>,
  input: CreateRoomTypeInput,
): Promise<Result<RoomType, CreateRoomTypeError>> {
  if (isNegative(input.rate)) return err({ kind: 'NegativeRate' });
  try {
    type Outcome = Result<RoomType, CreateRoomTypeError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();
      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, input.businessUnitId);
      if (!isOk(unit)) return err(unit.error);
      return ok(
        await insertRoomType(tx, {
          tenantId: ctx.tenantId,
          businessUnitId: unit.value.id,
          name: input.name,
          capacity: input.capacity,
          rate: input.rate,
          sortOrder: input.sortOrder ?? 0,
          metadata: input.metadata ?? {},
        }),
      );
    });
  } catch (e: unknown) {
    if (isRoomTypeNameUniqueViolation(e)) {
      return err({ kind: 'RoomTypeNameAlreadyExists', name: input.name });
    }
    throw e;
  }
}

export type UpdateRoomTypeError =
  | BusinessUnitGateError
  | { kind: 'RoomTypeNotFound'; id: RoomTypeId }
  | { kind: 'CannotUpdateInactiveRoomType'; id: RoomTypeId }
  | { kind: 'NegativeRate' }
  | { kind: 'RoomTypeNameAlreadyExists'; name: string };

/**
 * Change a room type's name, capacity, price, order or metadata
 * (ADR 0013). Reservations already made keep the room and the price
 * they have.
 */
export async function updateRoomType(
  db: Database,
  deps: Pick<AccommodationDeps, 'businessUnits'>,
  businessUnitId: BusinessUnitId,
  id: RoomTypeId,
  fields: Partial<UpdatableRoomTypeFields>,
): Promise<Result<RoomType, UpdateRoomTypeError>> {
  if (fields.rate !== undefined && isNegative(fields.rate)) return err({ kind: 'NegativeRate' });
  try {
    type Outcome = Result<RoomType, UpdateRoomTypeError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
      if (!isOk(unit)) return err(unit.error);

      const type = await findRoomTypeById(tx, businessUnitId, id);
      if (type === null) return err({ kind: 'RoomTypeNotFound', id });
      if (!type.isActive) return err({ kind: 'CannotUpdateInactiveRoomType', id });

      await updateRoomTypeFields(tx, id, fields);
      const refreshed = await findRoomTypeById(tx, businessUnitId, id);
      if (refreshed === null) throw new Error(`updateRoomType: ${id} disappeared mid-transaction`);
      return ok(refreshed);
    });
  } catch (e: unknown) {
    if (isRoomTypeNameUniqueViolation(e) && fields.name !== undefined) {
      return err({ kind: 'RoomTypeNameAlreadyExists', name: fields.name });
    }
    throw e;
  }
}

export type RoomTypeLifecycleError =
  | BusinessUnitGateError
  | { kind: 'RoomTypeNotFound'; id: RoomTypeId }
  | { kind: 'RoomTypeHasActiveRooms'; id: RoomTypeId; activeRooms: number };

async function changeRoomTypeLifecycle(
  db: Database,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
  id: RoomTypeId,
  event: 'deactivate' | 'reactivate',
  reason: string | undefined,
): Promise<Result<RoomType, RoomTypeLifecycleError>> {
  type Outcome = Result<RoomType, RoomTypeLifecycleError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(unit)) return err(unit.error);

    // Creating a room takes this lock too, so a room cannot be put into
    // the type while it is being deactivated.
    await lockBooking(tx, businessUnitId);
    const current = await findRoomTypeById(tx, businessUnitId, id);
    if (current === null) return err({ kind: 'RoomTypeNotFound', id });

    const plan = planLifecycleChange(current, event, reason, deps.clock());
    if (plan === null) return ok(current);
    if (plan.moves && event === 'deactivate') {
      const activeRooms = await countActiveRoomsOfType(tx, id);
      if (activeRooms > 0) return err({ kind: 'RoomTypeHasActiveRooms', id, activeRooms });
    }
    await writeRoomTypeLifecycle(tx, id, plan.isActive, plan.metadata);

    const refreshed = await findRoomTypeById(tx, businessUnitId, id);
    if (refreshed === null) throw new Error(`room type ${id} disappeared mid-transaction`);
    return ok(refreshed);
  });
}

/** Deactivate a room type. Refused while it has an active room. Idempotent (ADR 0013). */
export function deactivateRoomType(
  db: Database,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
  id: RoomTypeId,
  reason?: string,
): Promise<Result<RoomType, RoomTypeLifecycleError>> {
  return changeRoomTypeLifecycle(db, deps, businessUnitId, id, 'deactivate', reason);
}

/** Reactivate a room type. Idempotent (ADR 0013). */
export function reactivateRoomType(
  db: Database,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
  id: RoomTypeId,
  reason?: string,
): Promise<Result<RoomType, RoomTypeLifecycleError>> {
  return changeRoomTypeLifecycle(db, deps, businessUnitId, id, 'reactivate', reason);
}
