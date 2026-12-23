import {
  FOUND_ITEM_CLOSING_NOTE_MAX_LENGTH,
  FOUND_ITEM_DESCRIPTION_MAX_LENGTH,
  FOUND_ITEM_OUTCOMES,
  FOUND_ITEM_STORAGE_MAX_LENGTH,
  type FoundItemOutcome,
  type UpdatableFoundItemFields,
} from '@bi/accommodation';
import {
  type InvalidIdError,
  type Result,
  type RoomId,
  type RoomReservationId,
  err,
  isOk,
  isValidUuid,
  ok,
  parseRoomId,
  parseRoomReservationId,
} from '@bi/core';
import { z } from 'zod';

/**
 * Request validation for lost and found, in the usual two stages: Zod
 * for shape, then the domain parsers for ids. Words are trimmed here,
 * so the services store them as they arrive.
 *
 * A description and a closing note can name a person. Zod's issues say
 * which field is wrong and how, never what it held.
 */

type InvalidBody = { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] };

const description = z.string().trim().min(1).max(FOUND_ITEM_DESCRIPTION_MAX_LENGTH);
const storage = z.string().trim().min(1).max(FOUND_ITEM_STORAGE_MAX_LENGTH);

// -----------------------------------------------------------------------------
// POST .../found-items
// -----------------------------------------------------------------------------

const registerBodySchema = z
  .object({
    // The client's own id for this request: a UUID.
    clientRequestId: z.string(),
    description,
    // Where it is kept. The form's own words: the server offers none.
    storage,
    // The room it was found in. Left out for a public area.
    roomId: z.string().optional(),
  })
  .strict();

export function parseRegisterFoundItemBody(
  raw: unknown,
): Result<
  { clientRequestId: string; description: string; storage: string; roomId?: RoomId },
  | InvalidBody
  | { kind: 'InvalidClientRequestId' }
  | { kind: 'InvalidRoomId'; details: InvalidIdError }
> {
  const shape = registerBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const b = shape.data;
  if (!isValidUuid(b.clientRequestId)) return err({ kind: 'InvalidClientRequestId' });
  const parsed = {
    clientRequestId: b.clientRequestId,
    description: b.description,
    storage: b.storage,
  };
  if (b.roomId === undefined) return ok(parsed);
  const room = parseRoomId(b.roomId);
  if (!isOk(room)) return err({ kind: 'InvalidRoomId', details: room.error });
  return ok({ ...parsed, roomId: room.value });
}

// -----------------------------------------------------------------------------
// GET .../found-items
// -----------------------------------------------------------------------------

const listQuerySchema = z.object({ reservationId: z.string().optional() }).strict();

export function parseFoundItemsQuery(
  raw: unknown,
): Result<
  { reservationId?: RoomReservationId },
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidReservationId'; details: InvalidIdError }
> {
  const shape = listQuerySchema.safeParse(raw ?? {});
  if (!shape.success) return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  if (shape.data.reservationId === undefined) return ok({});
  const id = parseRoomReservationId(shape.data.reservationId);
  if (!isOk(id)) return err({ kind: 'InvalidReservationId', details: id.error });
  return ok({ reservationId: id.value });
}

// -----------------------------------------------------------------------------
// PATCH .../found-items/:id
// -----------------------------------------------------------------------------

const updateBodySchema = z
  .object({ description: description.optional(), storage: storage.optional() })
  .strict();

/** An empty body is a request to change nothing (ADR 0013). */
export function parseUpdateFoundItemBody(
  raw: unknown,
): Result<Partial<UpdatableFoundItemFields>, InvalidBody> {
  const shape = updateBodySchema.safeParse(raw ?? {});
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const fields: Partial<UpdatableFoundItemFields> = {};
  if (shape.data.description !== undefined) fields.description = shape.data.description;
  if (shape.data.storage !== undefined) fields.storage = shape.data.storage;
  return ok(fields);
}

// -----------------------------------------------------------------------------
// POST .../found-items/:id/close
// -----------------------------------------------------------------------------

const closeBodySchema = z
  .object({
    outcome: z.enum(FOUND_ITEM_OUTCOMES),
    // To whom it went, or how. Whether one is required depends on the
    // outcome, which the service says.
    note: z.string().trim().max(FOUND_ITEM_CLOSING_NOTE_MAX_LENGTH).optional(),
  })
  .strict();

export function parseCloseFoundItemBody(
  raw: unknown,
): Result<{ outcome: FoundItemOutcome; note?: string }, InvalidBody> {
  const shape = closeBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const { outcome, note } = shape.data;
  return ok(note === undefined || note === '' ? { outcome } : { outcome, note });
}
