import {
  type BusinessUnitId,
  type Money,
  type RatePlanId,
  type RoomId,
  type RoomReservationId,
  type RoomTypeId,
  money,
} from '@bi/core';
import {
  RESERVATION_STATUSES,
  type roomReservations,
} from '../infrastructure/db/tables/room-reservations.js';
import { parseCurrencyFromDb } from './currency.js';

export { RESERVATION_STATUSES };
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/**
 * The statuses in which a reservation holds its room. Paired with the
 * `where` of the exclusion constraint `room_reservations_no_double_hold`,
 * last written by migration 0001: a status added here is added there,
 * in a new migration.
 */
export const HOLDING_STATUSES = [
  'booked',
  'confirmed',
  'in-house',
] as const satisfies readonly ReservationStatus[];

export const holdsRoom = (status: ReservationStatus): boolean =>
  HOLDING_STATUSES.some((holding) => holding === status);

/** The statuses of a reservation whose guest has not come yet: it can be confirmed, cancelled, checked in. */
export const EXPECTED_STATUSES = [
  'booked',
  'confirmed',
] as const satisfies readonly ReservationStatus[];

export const isExpected = (status: ReservationStatus): boolean =>
  EXPECTED_STATUSES.some((expected) => expected === status);

/** Closed-enum parser for a reservation's status. Throws on a value the DB CHECK should have refused. */
export function parseReservationStatus(raw: string): ReservationStatus {
  const found = RESERVATION_STATUSES.find((s) => s === raw);
  if (found === undefined) {
    throw new Error(`parseReservationStatus: unknown reservation status "${raw}"`);
  }
  return found;
}

/** Paired with the DB CHECKs of `app.room_reservations` in migration 0000 (ADR 0012). */
export const RESERVATION_GUEST_NAME_MAX_LENGTH = 120;
export const RESERVATION_EMAIL_MAX_LENGTH = 254;
export const RESERVATION_PHONE_MAX_LENGTH = 40;
export const RESERVATION_CONTACT_MIN_LENGTH = 3;
export const RESERVATION_CHANNEL_MAX_LENGTH = 40;
export const RESERVATION_REQUESTS_MAX_LENGTH = 500;
export const RESERVATION_GUESTS_MAX = 20;
export const RESERVATION_NIGHTS_MAX = 365;
/** Longest note on a change of status. Kept in `metadata`, so only the application holds it. */
export const RESERVATION_NOTE_MAX_LENGTH = 500;

/** The channel a reservation has when none is named. */
export const DEFAULT_RESERVATION_CHANNEL = 'Phone and email';

/**
 * The channels the booking form offers. Labels only: nothing is
 * connected to any of them, and a reservation may carry a label that is
 * not in this list. They are the frontend's.
 */
export const RESERVATION_CHANNELS = [
  'Direct website',
  'Online travel agency',
  'Phone and email',
  'Corporate',
  'Travel agency',
  'Walk-in',
] as const;

/** One status a reservation had: when it was set, by which user, with a note if one was given. */
export type ReservationStatusEvent = {
  readonly status: ReservationStatus;
  /** ISO 8601. */
  readonly at: string;
  /** The signed-in user, or `SYSTEM_ACTOR_ID`. */
  readonly by: string;
  readonly note: string | null;
};

/**
 * Domain shape of a Reservation row: a room held for a guest for some
 * nights. See docs/modules/accommodation.md, "Reservation".
 *
 * `arrival` and `departure` are calendar dates, `Date` values at UTC
 * midnight; the nights are from `arrival` up to, not including,
 * `departure`. `rate` is the price per night for the room, VAT
 * included, as worked out when the reservation was made.
 *
 * The guest's name, e-mail address and phone number are personal data:
 * never log them.
 */
export type Reservation = {
  readonly id: RoomReservationId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly number: number;
  readonly guestName: string;
  readonly guestEmail: string | null;
  readonly guestPhone: string | null;
  readonly adults: number;
  readonly children: number;
  readonly roomTypeId: RoomTypeId;
  readonly roomId: RoomId;
  readonly arrival: Date;
  readonly departure: Date;
  readonly ratePlanId: RatePlanId;
  readonly rate: Money;
  readonly channel: string;
  readonly requests: string | null;
  readonly status: ReservationStatus;
  /** The moment of check-in: set from `in-house` on, `null` before. */
  readonly checkedInAt: Date | null;
  /** The moment of check-out: set once `checked-out`, `null` before. */
  readonly checkedOutAt: Date | null;
  readonly clientRequestId: string;
  readonly createdBy: string;
  readonly statusHistory: readonly ReservationStatusEvent[];
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * The status history kept under `metadata.status_history`, parsed
 * structurally. The services are the only writers, so anything else
 * there is an invariant violation and throws.
 */
export function statusHistoryOf(metadata: Record<string, unknown>): ReservationStatusEvent[] {
  const raw = metadata.status_history;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new Error('reservation: metadata.status_history is not a list');
  }
  return raw.map((entry: unknown): ReservationStatusEvent => {
    if (typeof entry !== 'object' || entry === null) {
      throw new Error('reservation: a status_history entry is not an object');
    }
    const e = entry as Record<string, unknown>;
    if (typeof e.status !== 'string' || typeof e.at !== 'string' || typeof e.by !== 'string') {
      throw new Error('reservation: a status_history entry is malformed');
    }
    if (e.note !== null && typeof e.note !== 'string') {
      throw new Error('reservation: a status_history note is malformed');
    }
    return { status: parseReservationStatus(e.status), at: e.at, by: e.by, note: e.note };
  });
}

/**
 * The key in `metadata` that marks a stay which ended with something
 * still to invoice: `{ at, by, reason, cancelledInvoice }`. It is what
 * the front desk's list of unpaid stays is read by, and it is removed
 * when every bill with something on it has a standing invoice.
 *
 *   - The guest left without paying: `reason` is what the reception
 *     said.
 *   - One of two bills was paid and the other was not, or a charge was
 *     added after the stay had ended: `reason` is `null`.
 *   - An invoice was cancelled: `reason` is why, and `cancelledInvoice`
 *     its number as printed.
 */
export const LEFT_UNPAID_KEY = 'left_unpaid';

/** What `metadata.left_unpaid` holds. */
export type LeftUnpaid = {
  readonly at: string;
  readonly by: string;
  readonly reason: string | null;
  /** The number of the invoice whose cancellation opened the bill again, or `null`. */
  readonly cancelledInvoice: string | null;
};

/** Longest reason for leaving without paying. Kept in `metadata`, so only the application holds it. */
export const UNPAID_REASON_MAX_LENGTH = 200;

/** The mark a stay carries when it ended with something still to invoice, or `null`. */
export function leftUnpaidOf(metadata: Record<string, unknown>): LeftUnpaid | null {
  const raw = metadata[LEFT_UNPAID_KEY];
  if (raw === undefined) return null;
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('reservation: metadata.left_unpaid is not an object');
  }
  const r = raw as Record<string, unknown>;
  // A mark written before invoices could be cancelled has no `cancelledInvoice`.
  const cancelledInvoice = r.cancelledInvoice ?? null;
  if (
    typeof r.at !== 'string' ||
    typeof r.by !== 'string' ||
    (r.reason !== null && typeof r.reason !== 'string') ||
    (cancelledInvoice !== null && typeof cancelledInvoice !== 'string')
  ) {
    throw new Error('reservation: metadata.left_unpaid is malformed');
  }
  return { at: r.at, by: r.by, reason: r.reason, cancelledInvoice };
}

/** A new `metadata` with the mark set, or with it removed when `mark` is `null`. Pure. */
export function metadataWithLeftUnpaid(
  metadata: Record<string, unknown>,
  mark: LeftUnpaid | null,
): Record<string, unknown> {
  const { [LEFT_UNPAID_KEY]: _old, ...rest } = metadata;
  return mark === null ? rest : { ...rest, [LEFT_UNPAID_KEY]: mark };
}

/** A new `metadata` with one more status event. Pure; the input is not changed. */
export function metadataWithStatusEvent(
  metadata: Record<string, unknown>,
  event: ReservationStatusEvent,
): Record<string, unknown> {
  return { ...metadata, status_history: [...statusHistoryOf(metadata), event] };
}

export function rowToReservation(row: typeof roomReservations.$inferSelect): Reservation {
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    number: row.number,
    guestName: row.guestName,
    guestEmail: row.guestEmail,
    guestPhone: row.guestPhone,
    adults: row.adults,
    children: row.children,
    roomTypeId: row.roomTypeId,
    roomId: row.roomId,
    arrival: row.arrival,
    departure: row.departure,
    ratePlanId: row.ratePlanId,
    rate: money(
      row.rateAmount,
      parseCurrencyFromDb(row.rateCurrency, 'room_reservations.rate_currency'),
    ),
    channel: row.channel,
    requests: row.requests,
    status: parseReservationStatus(row.status),
    checkedInAt: row.checkedInAt,
    checkedOutAt: row.checkedOutAt,
    clientRequestId: row.clientRequestId,
    createdBy: row.createdBy,
    statusHistory: statusHistoryOf(row.metadata),
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Pure rules.
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

/** Is this a calendar date as this module holds them: a valid `Date` at UTC midnight? */
export function isCalendarDate(date: Date): boolean {
  return !Number.isNaN(date.getTime()) && date.getTime() % DAY_MS === 0;
}

/** How many nights a stay has: the dates from `arrival` up to, not including, `departure`. */
export function nightsOf(arrival: Date, departure: Date): number {
  return Math.round((departure.getTime() - arrival.getTime()) / DAY_MS);
}

/** `R-00042`: a reservation's number as people say it. */
export function formatReservationCode(number: number): string {
  return `R-${String(number).padStart(5, '0')}`;
}

/**
 * The changes of status a person can ask for by name. A reservation is
 * `booked` by being made; `in-house` and `checked-out` are check-in and
 * check-out, which are operations of their own.
 */
export type ReservationStatusChange = 'confirmed' | 'cancelled' | 'no-show';

/**
 * May a reservation go from one status to another (docs/modules/
 * accommodation.md, "Lifecycle")? `today` is the venue's calendar date.
 *
 *   - `same`: it already has that status; nothing to do.
 *   - `too_early`: a guest who has not yet been due cannot be a no-show.
 *   - `not_allowed`: `cancelled`, `no-show` and `checked-out` are
 *     final, a guest in the house is neither cancelled nor a no-show,
 *     and a confirmed reservation is not un-confirmed.
 */
export function checkStatusChange(
  current: ReservationStatus,
  target: ReservationStatusChange,
  dates: { arrival: Date; today: Date },
): 'ok' | 'same' | 'too_early' | 'not_allowed' {
  if (current === target) return 'same';
  if (!isExpected(current)) return 'not_allowed';
  if (target === 'confirmed') return current === 'booked' ? 'ok' : 'not_allowed';
  if (target === 'no-show' && dates.today.getTime() < dates.arrival.getTime()) return 'too_early';
  return 'ok';
}

/**
 * May this reservation's guest be checked in today (docs/modules/
 * accommodation.md, "Checking a guest in")? `today` is the venue's
 * calendar date.
 *
 *   - `same`: the guest is in the house already.
 *   - `not_allowed`: the reservation is cancelled, a no-show, or over.
 *   - `too_early`: the stay has not begun.
 *   - `stay_ended`: no night of it is left. A guest who never came is a
 *     no-show, not a late arrival.
 */
export function checkCheckIn(
  reservation: Pick<Reservation, 'status' | 'arrival' | 'departure'>,
  today: Date,
): 'ok' | 'same' | 'not_allowed' | 'too_early' | 'stay_ended' {
  if (reservation.status === 'in-house') return 'same';
  if (!isExpected(reservation.status)) return 'not_allowed';
  if (today.getTime() < reservation.arrival.getTime()) return 'too_early';
  if (today.getTime() >= reservation.departure.getTime()) return 'stay_ended';
  return 'ok';
}

/**
 * The date from which a reservation no longer keeps its room from
 * others. Its departure; but **a guest who is still in the house has
 * the room through tonight whatever the departure date says** (ADR
 * 0024: an overstay). `today` is the venue's calendar date.
 */
export function heldUntil(
  reservation: Pick<Reservation, 'status' | 'departure'>,
  today: Date,
): Date {
  if (reservation.status !== 'in-house') return reservation.departure;
  const tomorrow = new Date(today.getTime() + DAY_MS);
  return reservation.departure.getTime() > tomorrow.getTime() ? reservation.departure : tomorrow;
}

/**
 * Does this reservation keep its room from a stay of these nights?
 * Two stays share a night when each begins before the other ends.
 *
 * The same rule as `findFreeRooms` asks the database; this one is for
 * working a plan out in memory. Keep them alike.
 */
export function blocksStay(
  reservation: Pick<Reservation, 'status' | 'arrival' | 'departure'>,
  stay: { arrival: Date; departure: Date },
  today: Date,
): boolean {
  return (
    holdsRoom(reservation.status) &&
    reservation.arrival.getTime() < stay.departure.getTime() &&
    heldUntil(reservation, today).getTime() > stay.arrival.getTime()
  );
}
