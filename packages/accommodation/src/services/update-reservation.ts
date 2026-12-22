import {
  type BusinessUnitId,
  type Result,
  type RoomReservationId,
  err,
  getCurrentTenantContext,
  isOk,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  RESERVATION_GUESTS_MAX,
  UPDATABLE_RESERVATION_FIELDS,
  type UpdatableReservationFields,
  holdsRoom,
  metadataWithChangeEvent,
} from '../domain/reservation.js';
import {
  type ReservationDetails,
  findReservationDetails,
  lockReservationById,
  writeReservationGuest,
} from '../infrastructure/repositories/reservation-repository.js';
import { findRoomTypeById } from '../infrastructure/repositories/room-type-repository.js';
import { listStandingGuests } from '../infrastructure/repositories/stay-guest-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import type { ReservationNotChangeableError } from './change-reservation-dates.js';
import type { ReservationNotFoundError } from './change-reservation.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/**
 * Why a reservation's guest was not corrected.
 *
 *   - `InvalidGuests`: at least one adult, no negative child, whole
 *     numbers.
 *   - `TooManyGuests`: adults and children together do not fit the room
 *     type.
 *   - `FewerThanGuestsEntered`: `entered` guests stand on the stay
 *     already. One is taken off the stay first.
 */
export type UpdateReservationError =
  | BusinessUnitGateError
  | ReservationNotFoundError
  | ReservationNotChangeableError
  | { kind: 'InvalidGuests' }
  | { kind: 'TooManyGuests'; capacity: number }
  | { kind: 'FewerThanGuestsEntered'; entered: number };

/**
 * Correct the guest of a reservation (docs/modules/accommodation.md,
 * "Correcting the guest"; ADR 0013): any of the name, the e-mail, the
 * phone, the number of adults and children, and the reservation's note
 * (`requests`; `null` clears it). Only the fields given change; none
 * given, or all as they are, changes and records nothing.
 *
 * Strings must arrive trimmed and within their limits; the HTTP layer
 * sees to that, and anything else fails a CHECK of the database.
 * **The name, the contact and the note are personal data: never log
 * this input.**
 * The history records which fields changed and never their values.
 *
 * Not for a stay that is over, cancelled or a no-show. It takes the
 * reservation's row and not the booking lock: nothing here decides who
 * holds a room. The bill follows by itself, because the tourist tax of
 * anyone not yet entered as a guest is worked out from these numbers.
 *
 * Tenant context required. `err` means nothing was written.
 */
export async function updateReservation(
  db: Database,
  deps: AccommodationDeps,
  input: {
    businessUnitId: BusinessUnitId;
    id: RoomReservationId;
    fields: Partial<UpdatableReservationFields>;
  },
): Promise<Result<ReservationDetails, UpdateReservationError>> {
  const { businessUnitId, id, fields } = input;
  type Outcome = Result<ReservationDetails, UpdateReservationError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);

    const current = await lockReservationById(tx, businessUnitId, id);
    if (current === null) return err({ kind: 'ReservationNotFound', id });
    if (!holdsRoom(current.status)) {
      return err({ kind: 'ReservationNotChangeable', id, status: current.status });
    }

    const changed = UPDATABLE_RESERVATION_FIELDS.filter(
      (field) => fields[field] !== undefined && fields[field] !== current[field],
    );
    if (changed.length > 0) {
      const adults = fields.adults ?? current.adults;
      const children = fields.children ?? current.children;
      if (changed.includes('adults') || changed.includes('children')) {
        const whole = (n: number, min: number) =>
          Number.isInteger(n) && n >= min && n <= RESERVATION_GUESTS_MAX;
        if (!whole(adults, 1) || !whole(children, 0)) return err({ kind: 'InvalidGuests' });
        const type = await findRoomTypeById(tx, businessUnitId, current.roomTypeId);
        // room_reservations_type_in_business_unit_fk says it exists.
        if (type === null) throw new Error(`reservation ${id}: its room type is missing`);
        if (adults + children > type.capacity) {
          return err({ kind: 'TooManyGuests', capacity: type.capacity });
        }
        const entered = (await listStandingGuests(tx, id)).length;
        if (adults + children < entered) return err({ kind: 'FewerThanGuestsEntered', entered });
      }

      const written: Partial<UpdatableReservationFields> = {};
      if (changed.includes('guestName') && fields.guestName !== undefined) {
        written.guestName = fields.guestName;
      }
      if (changed.includes('guestEmail') && fields.guestEmail !== undefined) {
        written.guestEmail = fields.guestEmail;
      }
      if (changed.includes('guestPhone') && fields.guestPhone !== undefined) {
        written.guestPhone = fields.guestPhone;
      }
      if (changed.includes('adults')) written.adults = adults;
      if (changed.includes('children')) written.children = children;
      if (changed.includes('requests') && fields.requests !== undefined) {
        written.requests = fields.requests;
      }

      await writeReservationGuest(
        tx,
        id,
        written,
        metadataWithChangeEvent(current.metadata, {
          kind: 'guest',
          at: deps.clock().toISOString(),
          by: ctx.userId,
          fields: changed,
        }),
      );
    }

    const details = await findReservationDetails(tx, businessUnitId, id);
    if (details === null) throw new Error(`reservation ${id} disappeared mid-transaction`);
    return ok(details);
  });
}
