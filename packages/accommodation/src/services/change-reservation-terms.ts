import {
  type BusinessUnitId,
  type Currency,
  type Money,
  type RatePlanId,
  type Result,
  type RoomId,
  type RoomReservationId,
  type RoomTypeId,
  equals,
  err,
  getCurrentTenantContext,
  isOk,
  localCalendarDateOf,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { nightlyRate } from '../domain/rate-plan.js';
import { type TermsOnRecord, isExpected, metadataWithChangeEvent } from '../domain/reservation.js';
import { findRatePlanById } from '../infrastructure/repositories/rate-plan-repository.js';
import {
  type ReservationDetails,
  findReservationDetails,
  lockBooking,
  lockReservationById,
  writeReservationTerms,
} from '../infrastructure/repositories/reservation-repository.js';
import { findFreeRooms, findRoomById } from '../infrastructure/repositories/room-repository.js';
import { findRoomTypeById } from '../infrastructure/repositories/room-type-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import type { ReservationNotChangeableError } from './change-reservation-dates.js';
import type { ReservationNotFoundError } from './change-reservation.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/**
 * What happens to the price per night: `keep` the stay's own (an
 * upgrade free of charge), or take the `new` one, which is what a
 * booking of the type and plan would get today. Never an amount.
 */
export type TermsPrice = 'keep' | 'new';

/**
 * Why a reservation's room type, plan and price were not changed.
 *
 *   - `TermsFixedAfterCheckIn`: the guest is in the house. The nights
 *     slept were sold at the stay's price.
 *   - `ReservationNotChangeable`: the stay is over, cancelled or a
 *     no-show.
 *   - `TooManyGuests`: the reservation's people do not fit the type.
 *   - `RateCurrencyDiffers`: the new price would be in another currency
 *     than the stay's; a bill is in one.
 *   - `RoomNotFree`: the room asked for is held for one of the nights,
 *     has a guest in it or is out of order. `NoRoomFree`: no room of
 *     the type is free for all the nights.
 */
export type ChangeReservationTermsError =
  | BusinessUnitGateError
  | ReservationNotFoundError
  | ReservationNotChangeableError
  | { kind: 'TermsFixedAfterCheckIn'; id: RoomReservationId }
  | { kind: 'RoomTypeNotFound'; id: RoomTypeId }
  | { kind: 'RoomTypeInactive'; id: RoomTypeId }
  | { kind: 'RatePlanNotFound'; id: RatePlanId }
  | { kind: 'RatePlanInactive'; id: RatePlanId }
  | { kind: 'TooManyGuests'; capacity: number }
  | { kind: 'RateCurrencyDiffers'; currency: Currency; rateCurrency: Currency }
  | { kind: 'RoomNotFound'; id: RoomId }
  | { kind: 'RoomNotOfType'; id: RoomId; roomTypeId: RoomTypeId }
  | { kind: 'RoomInactive'; id: RoomId }
  | { kind: 'RoomNotFree'; id: RoomId }
  | { kind: 'NoRoomFree'; roomTypeId: RoomTypeId };

/** The reservation as it now is, and the number of the room it left when it took another. */
export type ReservationWithNewTerms = ReservationDetails & {
  readonly movedFromRoom: string | null;
};

const onRecord = (details: {
  roomTypeName: string;
  ratePlanName: string;
  roomNumber: string;
  rate: Money;
}): TermsOnRecord => ({
  roomType: details.roomTypeName,
  ratePlan: details.ratePlanName,
  room: details.roomNumber,
  rateAmount: details.rate.amount.toString(),
  rateCurrency: details.rate.currency,
});

/**
 * Give a reservation that has not arrived another room type, rate plan
 * and price (docs/modules/accommodation.md, "Changing the room type,
 * the plan and the price"; ADR 0024, "Changing a stay"): an upgrade at
 * the desk before check-in, a booking changed by phone.
 *
 * A type or a plan left out stays. **No amount comes from the caller**:
 * the price per night is kept, or is the one a new booking of the type
 * and plan would get today.
 *
 * With a new type the reservation takes a room of it for all its
 * nights: the one asked for, otherwise the free one with the lowest
 * number, as when it was made. With the same type it keeps its room
 * unless one is asked for.
 *
 * Under the venue's booking lock, like everything that decides who
 * holds a room. Nothing that differs from what the reservation has
 * changes and records nothing. The bill follows by itself: before
 * check-in no night has been charged.
 *
 * Tenant context required. `err` means nothing was written.
 */
export async function changeReservationTerms(
  db: Database,
  deps: AccommodationDeps,
  input: {
    businessUnitId: BusinessUnitId;
    id: RoomReservationId;
    roomTypeId?: RoomTypeId;
    ratePlanId?: RatePlanId;
    roomId?: RoomId;
    price: TermsPrice;
  },
): Promise<Result<ReservationWithNewTerms, ChangeReservationTermsError>> {
  const { businessUnitId, id } = input;
  type Outcome = Result<ReservationWithNewTerms, ChangeReservationTermsError>;

  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);

    await lockBooking(tx, businessUnitId);
    const current = await lockReservationById(tx, businessUnitId, id);
    if (current === null) return err({ kind: 'ReservationNotFound', id });
    if (current.status === 'in-house') return err({ kind: 'TermsFixedAfterCheckIn', id });
    if (!isExpected(current.status)) {
      return err({ kind: 'ReservationNotChangeable', id, status: current.status });
    }
    const before = await findReservationDetails(tx, businessUnitId, id);
    if (before === null) throw new Error(`reservation ${id} disappeared mid-transaction`);

    // The type and the plan: the one asked for, of this venue and active, or the one it has.
    const typeId = input.roomTypeId ?? current.roomTypeId;
    const type = await findRoomTypeById(tx, businessUnitId, typeId);
    const typeChanges = typeId !== current.roomTypeId;
    if (type === null) {
      // room_reservations_type_in_business_unit_fk says its own type exists.
      if (!typeChanges) throw new Error(`reservation ${id}: its room type is missing`);
      return err({ kind: 'RoomTypeNotFound', id: typeId });
    }
    if (typeChanges && !type.isActive) return err({ kind: 'RoomTypeInactive', id: typeId });

    const planId = input.ratePlanId ?? current.ratePlanId;
    const plan = await findRatePlanById(tx, businessUnitId, planId);
    const planChanges = planId !== current.ratePlanId;
    if (plan === null) {
      if (!planChanges) throw new Error(`reservation ${id}: its rate plan is missing`);
      return err({ kind: 'RatePlanNotFound', id: planId });
    }
    if (planChanges && !plan.isActive) return err({ kind: 'RatePlanInactive', id: planId });

    if (typeChanges && current.adults + current.children > type.capacity) {
      return err({ kind: 'TooManyGuests', capacity: type.capacity });
    }

    // The price: the stay's own, or what a new booking of the type and plan gets today.
    let rate = current.rate;
    if (input.price === 'new') {
      rate = nightlyRate(type.rate, plan.adjustmentBp);
      if (rate.currency !== current.rate.currency) {
        return err({
          kind: 'RateCurrencyDiffers',
          currency: current.rate.currency,
          rateCurrency: rate.currency,
        });
      }
    }

    // The room: of the type, and free for every night of the stay.
    const today = localCalendarDateOf(deps.clock(), gate.value.timeZone);
    const stay = { arrival: current.arrival, departure: current.departure };
    let roomId = current.roomId;
    let roomNumber = before.roomNumber;
    // A room asked for is checked whenever it is not simply the room the reservation keeps.
    if (input.roomId !== undefined && (typeChanges || input.roomId !== current.roomId)) {
      const asked = await findRoomById(tx, businessUnitId, input.roomId);
      if (asked === null) return err({ kind: 'RoomNotFound', id: input.roomId });
      if (asked.roomTypeId !== type.id) {
        return err({ kind: 'RoomNotOfType', id: asked.id, roomTypeId: type.id });
      }
      if (!asked.isActive) return err({ kind: 'RoomInactive', id: asked.id });
      const free = await findFreeRooms(tx, businessUnitId, type.id, stay, today, id);
      if (!free.some((room) => room.id === asked.id)) {
        return err({ kind: 'RoomNotFree', id: asked.id });
      }
      roomId = asked.id;
      roomNumber = asked.number;
    } else if (typeChanges) {
      const free = await findFreeRooms(tx, businessUnitId, type.id, stay, today, id);
      const first = free[0];
      if (first === undefined) return err({ kind: 'NoRoomFree', roomTypeId: type.id });
      roomId = first.id;
      roomNumber = first.number;
    }

    if (!typeChanges && !planChanges && roomId === current.roomId && equals(rate, current.rate)) {
      return ok({ ...before, movedFromRoom: null });
    }

    await writeReservationTerms(tx, id, {
      roomTypeId: type.id,
      ratePlanId: plan.id,
      roomId,
      rate,
      metadata: metadataWithChangeEvent(current.metadata, {
        kind: 'terms',
        at: deps.clock().toISOString(),
        by: ctx.userId,
        from: onRecord({ ...before, rate: current.rate }),
        to: onRecord({
          roomTypeName: type.name,
          ratePlanName: plan.name,
          roomNumber,
          rate,
        }),
      }),
    });

    const details = await findReservationDetails(tx, businessUnitId, id);
    if (details === null) throw new Error(`reservation ${id} disappeared mid-transaction`);
    return ok({
      ...details,
      movedFromRoom: roomId === current.roomId ? null : before.roomNumber,
    });
  });
}
