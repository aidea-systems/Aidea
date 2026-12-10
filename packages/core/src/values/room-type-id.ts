import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type RoomTypeId = string & { readonly __brand: 'RoomTypeId' };

/**
 * Parses a string as a `RoomTypeId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseRoomTypeId(input: string): Result<RoomTypeId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as RoomTypeId);
}

/**
 * Brands a string as a `RoomTypeId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeRoomTypeId(value: string): RoomTypeId {
  return value as RoomTypeId;
}
