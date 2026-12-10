import {
  type BusinessUnitId,
  type RatePlanId,
  type Result,
  type RoomId,
  type RoomTypeId,
  err,
  getCurrentTenantContext,
  isOk,
  isValidUuid,
  localCalendarDateOf,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { nightlyRate } from '../domain/rate-plan.js';
import {
  DEFAULT_RESERVATION_CHANNEL,
  RESERVATION_GUESTS_MAX,
  RESERVATION_NIGHTS_MAX,
  isCalendarDate,
  metadataWithStatusEvent,
  nightsOf,
} from '../domain/reservation.js';
import { findRatePlanById } from '../infrastructure/repositories/rate-plan-repository.js';
import {
  type ReservationDetails,
  findReservationByClientRequestId,
  findReservationDetails,
  insertReservation,
  isReservationRequestRaceViolation,
  lockBooking,
  nextReservationNumber,
} from '../infrastructure/repositories/reservation-repository.js';
import { findFreeRooms, findRoomById } from '../infrastructure/repositories/room-repository.js';
import { findRoomTypeById } from '../infrastructure/repositories/room-type-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/**
 * What a client sends to make a reservation. No price: it is worked out
 * here from the room type and the rate plan.
 *
 * `arrival` and `departure` are calendar dates, `Date` values at UTC
 * midnight. `roomId` asks for one room of the type; left out, the free
 * room with the lowest number is held. `clientRequestId` is a UUID the
 * client makes up for this request and sends again unchanged if it has
 * to repeat it.
 *
 * Strings must arrive trimmed and within their limits; the HTTP layer
 * sees to that, and anything else fails a CHECK of the database. The
 * guest's name and contact are personal data: never log this input.
 */
export type CreateReservationInput = {
  businessUnitId: BusinessUnitId;
  clientRequestId: string;
  guestName: string;
  guestEmail?: string | null;
  guestPhone?: string | null;
  adults: number;
  children?: number;
  roomTypeId: RoomTypeId;
  roomId?: RoomId;
  arrival: Date;
  departure: Date;
  ratePlanId: RatePlanId;
  channel?: string;
  requests?: string | null;
  /**
   * `confirmed` when the guest has already confirmed, as when the
   * reception takes the booking itself; `booked`, the default, when
   * the confirmation is still to come.
   */
  status?: 'booked' | 'confirmed';
};

/**
 * Why a reservation was not made.
 *
 *   - `NoRoomFree`: no active room of the type is free for every night.
 *     There is no overbooking.
 *   - `RoomNotFree`: the room that was asked for is held for one of the
 *     nights. Other rooms of the type may be free.
 *   - `ArrivalInThePast`: `today` is the venue's own calendar date.
 */
export type CreateReservationError =
  | BusinessUnitGateError
  | { kind: 'RoomTypeNotFound'; id: RoomTypeId }
  | { kind: 'RoomTypeInactive'; id: RoomTypeId }
  | { kind: 'RatePlanNotFound'; id: RatePlanId }
  | { kind: 'RatePlanInactive'; id: RatePlanId }
  | {
      kind: 'InvalidDates';
      reason: 'not_calendar_dates' | 'departure_not_after_arrival' | 'too_long';
    }
  | { kind: 'ArrivalInThePast'; arrival: Date; today: Date }
  | { kind: 'InvalidGuests' }
  | { kind: 'TooManyGuests'; capacity: number }
  | { kind: 'RoomNotFound'; id: RoomId }
  | { kind: 'RoomNotOfType'; id: RoomId; roomTypeId: RoomTypeId }
  | { kind: 'RoomInactive'; id: RoomId }
  | { kind: 'RoomNotFree'; id: RoomId }
  | { kind: 'NoRoomFree'; roomTypeId: RoomTypeId };

/** A reservation as `createReservation` hands it back. `repeated`: it already existed for this request. */
export type CreatedReservation = ReservationDetails & { readonly repeated: boolean };

async function detailsOf(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: Parameters<typeof findReservationDetails>[2],
): Promise<ReservationDetails> {
  const details = await findReservationDetails(tx, businessUnitId, id);
  if (details === null) throw new Error(`reservation ${id} disappeared mid-transaction`);
  return details;
}

/**
 * Make a reservation (docs/modules/accommodation.md, "Making a
 * reservation"; ADR 0024). Sole sanctioned way a reservation comes to
 * exist.
 *
 * What it guarantees:
 *
 *   - **A room is held at once**, of the type asked for, for every
 *     night of the stay, or the reservation is refused. Looking for a
 *     free room and holding it happen under the venue's booking lock,
 *     so two receptionists taking the last room are served one after
 *     the other.
 *   - **The price per night is fixed here**, from the room type's price
 *     and the rate plan, and never moves afterwards.
 *   - **Safe to repeat.** A request whose id was already written
 *     returns the reservation it made, `repeated: true`, and holds no
 *     second room. The two requests are not compared.
 *
 * Whoever is signed in may make one (until the server has roles); the
 * reservation records them.
 *
 * `clientRequestId` must be a UUID; the HTTP layer validates it, and
 * anything else here is a programming error and throws.
 *
 * Tenant context required.
 */
export async function createReservation(
  db: Database,
  deps: AccommodationDeps,
  input: CreateReservationInput,
): Promise<Result<CreatedReservation, CreateReservationError>> {
  if (!isValidUuid(input.clientRequestId)) {
    throw new Error('createReservation: clientRequestId must be a UUID');
  }
  const { businessUnitId, clientRequestId, arrival, departure } = input;
  const children = input.children ?? 0;

  type Outcome = Result<CreatedReservation, CreateReservationError>;
  const inTx = async (tx: TenantTx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();

    // 1. Repeat.
    const existing = await findReservationByClientRequestId(tx, businessUnitId, clientRequestId);
    if (existing !== null) {
      return ok({ ...(await detailsOf(tx, businessUnitId, existing.id)), repeated: true });
    }

    // 2. Where.
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);
    const unit = gate.value;

    // 3. What.
    const type = await findRoomTypeById(tx, unit.id, input.roomTypeId);
    if (type === null) return err({ kind: 'RoomTypeNotFound', id: input.roomTypeId });
    if (!type.isActive) return err({ kind: 'RoomTypeInactive', id: type.id });
    const plan = await findRatePlanById(tx, unit.id, input.ratePlanId);
    if (plan === null) return err({ kind: 'RatePlanNotFound', id: input.ratePlanId });
    if (!plan.isActive) return err({ kind: 'RatePlanInactive', id: plan.id });

    // 4. When.
    if (!isCalendarDate(arrival) || !isCalendarDate(departure)) {
      return err({ kind: 'InvalidDates', reason: 'not_calendar_dates' });
    }
    const nights = nightsOf(arrival, departure);
    if (nights < 1) return err({ kind: 'InvalidDates', reason: 'departure_not_after_arrival' });
    if (nights > RESERVATION_NIGHTS_MAX) return err({ kind: 'InvalidDates', reason: 'too_long' });
    const now = deps.clock();
    const today = localCalendarDateOf(now, unit.timeZone);
    if (arrival.getTime() < today.getTime()) {
      return err({ kind: 'ArrivalInThePast', arrival, today });
    }

    // 5. Who.
    const whole = (n: number, min: number) =>
      Number.isInteger(n) && n >= min && n <= RESERVATION_GUESTS_MAX;
    if (!whole(input.adults, 1) || !whole(children, 0)) return err({ kind: 'InvalidGuests' });
    if (input.adults + children > type.capacity) {
      return err({ kind: 'TooManyGuests', capacity: type.capacity });
    }

    // 6. The room, under the venue's booking lock.
    await lockBooking(tx, unit.id);
    // A copy of this request may have been written while this one waited.
    const madeMeanwhile = await findReservationByClientRequestId(tx, unit.id, clientRequestId);
    if (madeMeanwhile !== null) {
      return ok({ ...(await detailsOf(tx, unit.id, madeMeanwhile.id)), repeated: true });
    }

    const free = await findFreeRooms(tx, unit.id, type.id, { arrival, departure }, today);
    let roomId: RoomId;
    if (input.roomId !== undefined) {
      const asked = await findRoomById(tx, unit.id, input.roomId);
      if (asked === null) return err({ kind: 'RoomNotFound', id: input.roomId });
      if (asked.roomTypeId !== type.id) {
        return err({ kind: 'RoomNotOfType', id: asked.id, roomTypeId: type.id });
      }
      if (!asked.isActive) return err({ kind: 'RoomInactive', id: asked.id });
      if (!free.some((room) => room.id === asked.id)) {
        return err({ kind: 'RoomNotFree', id: asked.id });
      }
      roomId = asked.id;
    } else {
      const first = free[0];
      if (first === undefined) return err({ kind: 'NoRoomFree', roomTypeId: type.id });
      roomId = first.id;
    }

    // 7. The price, and 8. the reservation.
    const by = ctx.userId;
    const status = input.status ?? 'booked';
    const reservation = await insertReservation(tx, {
      tenantId: ctx.tenantId,
      businessUnitId: unit.id,
      number: await nextReservationNumber(tx, unit.id),
      guestName: input.guestName,
      guestEmail: input.guestEmail ?? null,
      guestPhone: input.guestPhone ?? null,
      adults: input.adults,
      children,
      roomTypeId: type.id,
      roomId,
      arrival,
      departure,
      ratePlanId: plan.id,
      rate: nightlyRate(type.rate, plan.adjustmentBp),
      channel: input.channel ?? DEFAULT_RESERVATION_CHANNEL,
      requests: input.requests ?? null,
      status,
      clientRequestId,
      createdBy: by,
      metadata: metadataWithStatusEvent({}, { status, at: now.toISOString(), by, note: null }),
    });
    return ok({ ...(await detailsOf(tx, unit.id, reservation.id)), repeated: false });
  };

  try {
    return await withTenantTx(db, inTx);
  } catch (e: unknown) {
    // A racing copy of this request got there first; its reservation is
    // committed and the repeat check now finds it.
    if (!isReservationRequestRaceViolation(e)) throw e;
    return withTenantTx(db, inTx);
  }
}
