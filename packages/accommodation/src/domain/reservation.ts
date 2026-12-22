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
/** What a search for a stay is given: at least two characters (ADR 0014), and no more than a name is long. */
export const RESERVATION_SEARCH_MIN_LENGTH = 2;
export const RESERVATION_SEARCH_MAX_LENGTH = 100;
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

/** A stay's dates and room as a line of history keeps them: `YYYY-MM-DD` and the room's number as printed. */
export type StayOnRecord = {
  readonly arrival: string;
  readonly departure: string;
  readonly room: string;
};

/**
 * The reservation number a search names, or `null` when it names none:
 * "R-00369", "r369" and "369" are all 369. A number is at most nine
 * digits, which is what the column holds.
 */
export function reservationNumberIn(search: string): number | null {
  const found = /^(?:r\s*-?\s*)?0*(\d{1,9})$/iu.exec(search.trim());
  if (found === null || found[1] === undefined) return null;
  const number = Number(found[1]);
  return number > 0 ? number : null;
}

/**
 * What of a reservation's guest can be corrected after it is made
 * (ADR 0013; docs/modules/accommodation.md, "Correcting the guest").
 * Everything else of a reservation is fixed, or has an operation of
 * its own.
 */
export type UpdatableReservationFields = {
  guestName: string;
  guestEmail: string | null;
  guestPhone: string | null;
  adults: number;
  children: number;
  /** The reservation's note; `null` clears it. Personal data, like the name. */
  requests: string | null;
};

export const UPDATABLE_RESERVATION_FIELDS = [
  'guestName',
  'guestEmail',
  'guestPhone',
  'adults',
  'children',
  'requests',
] as const satisfies readonly (keyof UpdatableReservationFields)[];

/**
 * What a reservation was sold as, as its history keeps it: the room
 * type and the rate plan by the names they had then, the room by its
 * number, and the price per night. The amount is in minor units and
 * written as text, because the history is JSON.
 */
export type TermsOnRecord = {
  readonly roomType: string;
  readonly ratePlan: string;
  readonly room: string;
  readonly rateAmount: string;
  readonly rateCurrency: string;
};

/**
 * One change of a reservation after it was made, other than a change
 * of status: its dates, a correction of its guest, or its room type,
 * plan and price.
 *
 * **A correction names the fields that changed and never their
 * values**: a name, a phone number or what the note says is personal
 * data and is kept in one place, the reservation itself.
 */
export type ReservationChangeEvent =
  | {
      readonly kind: 'dates';
      /** ISO 8601. */
      readonly at: string;
      /** The signed-in user, or `SYSTEM_ACTOR_ID`. */
      readonly by: string;
      readonly from: StayOnRecord;
      readonly to: StayOnRecord;
    }
  | {
      readonly kind: 'guest';
      readonly at: string;
      readonly by: string;
      readonly fields: readonly (keyof UpdatableReservationFields)[];
    }
  | {
      readonly kind: 'terms';
      readonly at: string;
      readonly by: string;
      readonly from: TermsOnRecord;
      readonly to: TermsOnRecord;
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
  /** Every change of its dates and every correction of its guest, oldest first. */
  readonly changeHistory: readonly ReservationChangeEvent[];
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

const isStayOnRecord = (raw: unknown): raw is StayOnRecord => {
  if (typeof raw !== 'object' || raw === null) return false;
  const r = raw as Record<string, unknown>;
  return (
    typeof r.arrival === 'string' && typeof r.departure === 'string' && typeof r.room === 'string'
  );
};

const isTermsOnRecord = (raw: unknown): raw is TermsOnRecord => {
  if (typeof raw !== 'object' || raw === null) return false;
  const r = raw as Record<string, unknown>;
  return (
    typeof r.roomType === 'string' &&
    typeof r.ratePlan === 'string' &&
    typeof r.room === 'string' &&
    typeof r.rateAmount === 'string' &&
    /^\d+$/u.test(r.rateAmount) &&
    typeof r.rateCurrency === 'string'
  );
};

/**
 * The change history kept under `metadata.change_history`, parsed
 * structurally. The services are the only writers, so anything else
 * there is an invariant violation and throws.
 */
export function changeHistoryOf(metadata: Record<string, unknown>): ReservationChangeEvent[] {
  const raw = metadata.change_history;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new Error('reservation: metadata.change_history is not a list');
  }
  return raw.map((entry: unknown): ReservationChangeEvent => {
    if (typeof entry !== 'object' || entry === null) {
      throw new Error('reservation: a change_history entry is not an object');
    }
    const e = entry as Record<string, unknown>;
    if (typeof e.at !== 'string' || typeof e.by !== 'string') {
      throw new Error('reservation: a change_history entry is malformed');
    }
    if (e.kind === 'dates' && isStayOnRecord(e.from) && isStayOnRecord(e.to)) {
      return { kind: 'dates', at: e.at, by: e.by, from: e.from, to: e.to };
    }
    if (e.kind === 'guest' && Array.isArray(e.fields)) {
      const fields = UPDATABLE_RESERVATION_FIELDS.filter((field) =>
        (e.fields as unknown[]).includes(field),
      );
      if (fields.length === e.fields.length) return { kind: 'guest', at: e.at, by: e.by, fields };
    }
    if (e.kind === 'terms' && isTermsOnRecord(e.from) && isTermsOnRecord(e.to)) {
      return { kind: 'terms', at: e.at, by: e.by, from: e.from, to: e.to };
    }
    throw new Error('reservation: a change_history entry is malformed');
  });
}

/** A new `metadata` with one more change event. Pure; the input is not changed. */
export function metadataWithChangeEvent(
  metadata: Record<string, unknown>,
  event: ReservationChangeEvent,
): Record<string, unknown> {
  return { ...metadata, change_history: [...changeHistoryOf(metadata), event] };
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
    changeHistory: changeHistoryOf(row.metadata),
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

/** What `checkDateChange` makes of a change of a reservation's dates. */
export type DateChangeVerdict =
  | { readonly kind: 'ok'; readonly arrival: Date; readonly departure: Date }
  | { readonly kind: 'same' }
  | { readonly kind: 'not_changeable' }
  | { readonly kind: 'arrival_fixed' }
  | {
      readonly kind: 'invalid_dates';
      readonly reason: 'not_calendar_dates' | 'departure_not_after_arrival' | 'too_long';
    }
  | { readonly kind: 'arrival_in_the_past' }
  | { readonly kind: 'departure_in_the_past' };

/**
 * May a reservation's dates become these (docs/modules/
 * accommodation.md, "Changing the dates")? A date that is left out
 * stays as it is. `today` is the venue's calendar date. Pure; whether
 * a room is free for the new nights is asked elsewhere.
 *
 *   - `same`: they are the dates it has; nothing to do.
 *   - `not_changeable`: the stay is over, cancelled, or never came.
 *   - `arrival_fixed`: the guest is in the house; they arrived when
 *     they arrived.
 *   - `arrival_in_the_past`: a *new* arrival before today. An arrival
 *     that has already passed may stay as it is.
 *   - `departure_in_the_past`: a guest in the house leaves today at the
 *     earliest; a reservation that has not arrived needs a night still
 *     to stay, so its departure is after today.
 */
export function checkDateChange(
  reservation: Pick<Reservation, 'status' | 'arrival' | 'departure'>,
  change: { readonly arrival?: Date; readonly departure?: Date },
  today: Date,
): DateChangeVerdict {
  if (!holdsRoom(reservation.status)) return { kind: 'not_changeable' };
  const arrival = change.arrival ?? reservation.arrival;
  const departure = change.departure ?? reservation.departure;
  if (!isCalendarDate(arrival) || !isCalendarDate(departure)) {
    return { kind: 'invalid_dates', reason: 'not_calendar_dates' };
  }
  const arrivalMoves = arrival.getTime() !== reservation.arrival.getTime();
  const inHouse = reservation.status === 'in-house';
  if (inHouse && arrivalMoves) return { kind: 'arrival_fixed' };
  if (!arrivalMoves && departure.getTime() === reservation.departure.getTime()) {
    return { kind: 'same' };
  }
  const nights = nightsOf(arrival, departure);
  if (nights < 1) return { kind: 'invalid_dates', reason: 'departure_not_after_arrival' };
  if (nights > RESERVATION_NIGHTS_MAX) return { kind: 'invalid_dates', reason: 'too_long' };
  if (arrivalMoves && arrival.getTime() < today.getTime()) return { kind: 'arrival_in_the_past' };
  const earliestDeparture = inHouse ? today.getTime() : today.getTime() + DAY_MS;
  if (departure.getTime() < earliestDeparture) return { kind: 'departure_in_the_past' };
  return { kind: 'ok', arrival, departure };
}

/** A calendar date as a line of history and the wire carry it: `YYYY-MM-DD`. */
export const calendarDateText = (date: Date): string => date.toISOString().slice(0, 10);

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
