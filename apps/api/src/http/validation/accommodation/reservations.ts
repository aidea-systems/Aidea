import {
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  RESERVATION_CHANNEL_MAX_LENGTH,
  RESERVATION_CONTACT_MIN_LENGTH,
  RESERVATION_EMAIL_MAX_LENGTH,
  RESERVATION_GUESTS_MAX,
  RESERVATION_GUEST_NAME_MAX_LENGTH,
  RESERVATION_NOTE_MAX_LENGTH,
  RESERVATION_PHONE_MAX_LENGTH,
  RESERVATION_REQUESTS_MAX_LENGTH,
  RESERVATION_STATUSES,
  type ReservationCursor,
  type ReservationListFilters,
  type ReservationStatus,
  UNPAID_REASON_MAX_LENGTH,
} from '@bi/accommodation';
import {
  type InvalidIdError,
  type RatePlanId,
  type Result,
  type RoomId,
  type RoomTypeId,
  err,
  isOk,
  isValidUuid,
  ok,
  parseRatePlanId,
  parseRoomId,
  parseRoomReservationId,
  parseRoomTypeId,
} from '@bi/core';
import { z } from 'zod';
import { type InvalidCursorError, decodeCursor } from '../../cursors.js';
import { isoDateString } from '../iso-date.js';

/**
 * Request validation for reservations, in the usual two stages: Zod for
 * shape, then the domain parsers for ids.
 *
 * A reservation carries no price: the server works it out from the room
 * type and the rate plan. The schema is strict, so a client that sends
 * one is told so. Dates are `YYYY-MM-DD`.
 */

// -----------------------------------------------------------------------------
// POST .../reservations body
// -----------------------------------------------------------------------------

const contact = (max: number) => z.string().trim().min(RESERVATION_CONTACT_MIN_LENGTH).max(max);

const createBodySchema = z
  .object({
    // The client's own id for this request: a UUID.
    clientRequestId: z.string(),
    guestName: z.string().trim().min(1).max(RESERVATION_GUEST_NAME_MAX_LENGTH),
    guestEmail: contact(RESERVATION_EMAIL_MAX_LENGTH).optional(),
    guestPhone: contact(RESERVATION_PHONE_MAX_LENGTH).optional(),
    adults: z.number().int().min(1).max(RESERVATION_GUESTS_MAX),
    children: z.number().int().min(0).max(RESERVATION_GUESTS_MAX).optional(),
    roomTypeId: z.string(),
    roomId: z.string().optional(),
    arrival: isoDateString,
    departure: isoDateString,
    ratePlanId: z.string(),
    channel: z.string().trim().min(1).max(RESERVATION_CHANNEL_MAX_LENGTH).optional(),
    requests: z.string().trim().min(1).max(RESERVATION_REQUESTS_MAX_LENGTH).optional(),
    // `confirmed` when the guest has already confirmed. Nothing else can
    // be asked for: a reservation is made holding its room.
    status: z.enum(['booked', 'confirmed']).optional(),
  })
  .strict();

export type CreateReservationBodyError =
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidClientRequestId' }
  | { kind: 'InvalidRoomTypeId'; details: InvalidIdError }
  | { kind: 'InvalidRoomId'; details: InvalidIdError }
  | { kind: 'InvalidRatePlanId'; details: InvalidIdError };

export type ParsedCreateReservationBody = {
  clientRequestId: string;
  guestName: string;
  guestEmail?: string;
  guestPhone?: string;
  adults: number;
  children?: number;
  roomTypeId: RoomTypeId;
  roomId?: RoomId;
  arrival: Date;
  departure: Date;
  ratePlanId: RatePlanId;
  channel?: string;
  requests?: string;
  status?: 'booked' | 'confirmed';
};

export function parseCreateReservationBody(
  raw: unknown,
): Result<ParsedCreateReservationBody, CreateReservationBodyError> {
  const shape = createBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const b = shape.data;
  if (!isValidUuid(b.clientRequestId)) return err({ kind: 'InvalidClientRequestId' });
  const roomTypeId = parseRoomTypeId(b.roomTypeId);
  if (!isOk(roomTypeId)) return err({ kind: 'InvalidRoomTypeId', details: roomTypeId.error });
  const ratePlanId = parseRatePlanId(b.ratePlanId);
  if (!isOk(ratePlanId)) return err({ kind: 'InvalidRatePlanId', details: ratePlanId.error });

  const body: ParsedCreateReservationBody = {
    clientRequestId: b.clientRequestId,
    guestName: b.guestName,
    adults: b.adults,
    roomTypeId: roomTypeId.value,
    arrival: b.arrival,
    departure: b.departure,
    ratePlanId: ratePlanId.value,
  };
  if (b.roomId !== undefined) {
    const roomId = parseRoomId(b.roomId);
    if (!isOk(roomId)) return err({ kind: 'InvalidRoomId', details: roomId.error });
    body.roomId = roomId.value;
  }
  if (b.guestEmail !== undefined) body.guestEmail = b.guestEmail;
  if (b.guestPhone !== undefined) body.guestPhone = b.guestPhone;
  if (b.children !== undefined) body.children = b.children;
  if (b.channel !== undefined) body.channel = b.channel;
  if (b.requests !== undefined) body.requests = b.requests;
  if (b.status !== undefined) body.status = b.status;
  return ok(body);
}

// -----------------------------------------------------------------------------
// POST .../reservations/:id/{confirm,cancel,no-show} and .../room bodies
// -----------------------------------------------------------------------------

/** The note is trimmed here. A body may be left out altogether. */
const statusBodySchema = z
  .object({ note: z.string().trim().min(1).max(RESERVATION_NOTE_MAX_LENGTH).optional() })
  .strict();

export function parseStatusBody(
  raw: unknown,
): Result<{ note?: string }, { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }> {
  const shape = statusBodySchema.safeParse(raw ?? {});
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  return ok(shape.data.note === undefined ? {} : { note: shape.data.note });
}

/**
 * Check-out: a note, and the reason the guest leaves without paying
 * when the stay's bill has something on it. Both trimmed here. A body
 * may be left out.
 */
const checkOutBodySchema = z
  .object({
    note: z.string().trim().min(1).max(RESERVATION_NOTE_MAX_LENGTH).optional(),
    unpaidReason: z.string().trim().min(1).max(UNPAID_REASON_MAX_LENGTH).optional(),
  })
  .strict();

export function parseCheckOutBody(
  raw: unknown,
): Result<
  { note?: string; unpaidReason?: string },
  { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
> {
  const shape = checkOutBodySchema.safeParse(raw ?? {});
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const body: { note?: string; unpaidReason?: string } = {};
  if (shape.data.note !== undefined) body.note = shape.data.note;
  if (shape.data.unpaidReason !== undefined) body.unpaidReason = shape.data.unpaidReason;
  return ok(body);
}

/** Check-in: the room to put the guest in, if not the one held, and a note. A body may be left out. */
const checkInBodySchema = z
  .object({
    roomId: z.string().optional(),
    note: z.string().trim().min(1).max(RESERVATION_NOTE_MAX_LENGTH).optional(),
  })
  .strict();

export function parseCheckInBody(
  raw: unknown,
): Result<
  { roomId?: RoomId; note?: string },
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidRoomId'; details: InvalidIdError }
> {
  const shape = checkInBodySchema.safeParse(raw ?? {});
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const body: { roomId?: RoomId; note?: string } = {};
  if (shape.data.roomId !== undefined) {
    const roomId = parseRoomId(shape.data.roomId);
    if (!isOk(roomId)) return err({ kind: 'InvalidRoomId', details: roomId.error });
    body.roomId = roomId.value;
  }
  if (shape.data.note !== undefined) body.note = shape.data.note;
  return ok(body);
}

export function parseRoomBody(
  raw: unknown,
): Result<
  { roomId: RoomId },
  | { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidRoomId'; details: InvalidIdError }
> {
  const shape = z.object({ roomId: z.string() }).strict().safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  const roomId = parseRoomId(shape.data.roomId);
  if (!isOk(roomId)) return err({ kind: 'InvalidRoomId', details: roomId.error });
  return ok({ roomId: roomId.value });
}

// -----------------------------------------------------------------------------
// GET .../reservations query
// -----------------------------------------------------------------------------

/**
 * `from` and `to` are both inclusive: a reservation is listed when it
 * departs on or after `from` and arrives on or before `to`. `status`
 * takes several values, comma-separated (`?status=booked,confirmed`),
 * the convention of `validation/periods.ts`.
 */
const listQuerySchema = z.object({
  from: isoDateString.optional(),
  to: isoDateString.optional(),
  status: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export type ListReservationsQueryError =
  | { kind: 'InvalidQuery'; issues: z.core.$ZodIssue[] }
  | { kind: 'InvalidStatus'; value: string }
  | { kind: 'InvalidRange' }
  | { kind: 'InvalidCursor'; details: InvalidCursorError };

function validateCursor(parsed: unknown): ReservationCursor {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('cursor: not a plain object');
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.arrival !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(record.arrival)) {
    throw new Error('cursor.arrival: expected YYYY-MM-DD');
  }
  if (typeof record.id !== 'string') throw new Error('cursor.id: expected string');
  const id = parseRoomReservationId(record.id);
  if (!isOk(id)) throw new Error('cursor.id: not a valid UUID');
  return { arrival: record.arrival, id: id.value };
}

export function parseListReservationsQuery(
  raw: unknown,
): Result<
  { filters: ReservationListFilters; cursor: ReservationCursor | null; limit: number },
  ListReservationsQueryError
> {
  const shape = listQuerySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidQuery', issues: shape.error.issues });
  const q = shape.data;

  const filters: ReservationListFilters = {};
  if (q.from !== undefined) filters.from = q.from;
  if (q.to !== undefined) filters.to = q.to;
  if (q.from !== undefined && q.to !== undefined && q.to.getTime() < q.from.getTime()) {
    return err({ kind: 'InvalidRange' });
  }
  if (q.status !== undefined) {
    const statuses: ReservationStatus[] = [];
    for (const value of q.status.split(',')) {
      const status = RESERVATION_STATUSES.find((s) => s === value);
      if (status === undefined) return err({ kind: 'InvalidStatus', value });
      statuses.push(status);
    }
    filters.statuses = statuses;
  }

  let cursor: ReservationCursor | null = null;
  if (q.cursor !== undefined) {
    const decoded = decodeCursor(q.cursor, validateCursor);
    if (!isOk(decoded)) return err({ kind: 'InvalidCursor', details: decoded.error });
    cursor = decoded.value;
  }
  return ok({ filters, cursor, limit: q.limit ?? DEFAULT_LIST_LIMIT });
}
