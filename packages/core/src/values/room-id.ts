import { type Result, err, ok } from './result.js';
import { type InvalidIdError, isValidUuid } from './uuid-id.js';

export type RoomId = string & { readonly __brand: 'RoomId' };

/**
 * Parses a string as a `RoomId`. See `parseLegalEntityId` for the
 * shared pattern; the validation rules are identical (canonical UUID
 * shape, lenient on version/variant nibbles, raw input preserved on
 * error).
 */
export function parseRoomId(input: string): Result<RoomId, InvalidIdError> {
  if (!isValidUuid(input)) return err({ kind: 'InvalidId', input });
  return ok(input as RoomId);
}

/**
 * Brands a string as a `RoomId` without validation. See
 * `unsafeLegalEntityId` for the escape-hatch policy.
 */
export function unsafeRoomId(value: string): RoomId {
  return value as RoomId;
}
