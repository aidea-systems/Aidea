import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type RoomReservationId = string & { readonly __brand: 'RoomReservationId' };

/**
 * Parses a string as a `RoomReservationId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseRoomReservationId(input: string): Result<RoomReservationId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as RoomReservationId);
}

/**
 * Brands a string as a `RoomReservationId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeRoomReservationId(value: string): RoomReservationId {
  return value as RoomReservationId;
}
