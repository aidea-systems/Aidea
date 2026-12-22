import {
  type BusinessUnitId,
  type Money,
  type RatePlanId,
  type RoomId,
  type RoomReservationId,
  type RoomTypeId,
  money,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import {
  type SQL,
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  lt,
  lte,
  max,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { parseCurrencyFromDb } from '../../domain/currency.js';
import {
  EXPECTED_STATUSES,
  HOLDING_STATUSES,
  LEFT_UNPAID_KEY,
  RESERVATION_SEARCH_MAX_LENGTH,
  RESERVATION_SEARCH_MIN_LENGTH,
  type Reservation,
  type ReservationStatus,
  type UpdatableReservationFields,
  parseReservationStatus,
  reservationNumberIn,
  rowToReservation,
} from '../../domain/reservation.js';
import { roomRatePlans } from '../db/tables/room-rate-plans.js';
import { roomReservations } from '../db/tables/room-reservations.js';
import { roomTypes } from '../db/tables/room-types.js';
import { rooms } from '../db/tables/rooms.js';
import { MAX_LIST_LIMIT } from './room-type-repository.js';

/**
 * The venue's booking lock: an advisory lock per business unit, held
 * until the transaction ends.
 *
 * **Everything that decides which room is free takes it first**: making
 * a reservation, moving one to another room, and taking a room out of
 * use. Whoever holds it is the only one looking for a free room in that
 * venue and the only one taking a reservation number, which is what
 * makes "find a free room, then hold it" safe. The exclusion constraint
 * `room_reservations_no_double_hold` stands behind it.
 *
 * The key is prefixed, so it cannot collide with another module's
 * advisory locks.
 */
export async function lockBooking(tx: TenantTx, businessUnitId: BusinessUnitId): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended('accommodation.booking:' || ${businessUnitId}::uuid::text, 0))`,
  );
}

/** The next reservation number of a business unit. **Only under `lockBooking`.** */
export async function nextReservationNumber(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<number> {
  const rows = await tx
    .select({ last: max(roomReservations.number) })
    .from(roomReservations)
    .where(eq(roomReservations.businessUnitId, businessUnitId));
  return (rows[0]?.last ?? 0) + 1;
}

export type ReservationInsertData = {
  tenantId: string;
  businessUnitId: BusinessUnitId;
  number: number;
  guestName: string;
  guestEmail: string | null;
  guestPhone: string | null;
  adults: number;
  children: number;
  roomTypeId: RoomTypeId;
  roomId: RoomId;
  arrival: Date;
  departure: Date;
  ratePlanId: RatePlanId;
  rate: Money;
  channel: string;
  requests: string | null;
  /** The status it is made with: a reservation is made holding its room. */
  status: 'booked' | 'confirmed';
  clientRequestId: string;
  createdBy: string;
  metadata: Record<string, unknown>;
};

/** Insert a reservation, `booked` or `confirmed`. **The caller holds the venue's booking lock.** */
export async function insertReservation(
  tx: TenantTx,
  data: ReservationInsertData,
): Promise<Reservation> {
  const { rate, ...rest } = data;
  const inserted = await tx
    .insert(roomReservations)
    .values({ ...rest, rateAmount: rate.amount, rateCurrency: rate.currency })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error('insertReservation: returning() yielded no row');
  return rowToReservation(row);
}

/** The reservation with this id **in this business unit**, whatever its status. */
export async function findReservationById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: RoomReservationId,
): Promise<Reservation | null> {
  const rows = await tx
    .select()
    .from(roomReservations)
    .where(and(eq(roomReservations.id, id), eq(roomReservations.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToReservation(row) : null;
}

/** The same, with the row locked until the transaction ends: for a change of its status. */
export async function lockReservationById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: RoomReservationId,
): Promise<Reservation | null> {
  const rows = await tx
    .select()
    .from(roomReservations)
    .where(and(eq(roomReservations.id, id), eq(roomReservations.businessUnitId, businessUnitId)))
    .limit(1)
    .for('update');
  const row = rows[0];
  return row ? rowToReservation(row) : null;
}

/** The reservation a request with this client request id made in this business unit, or `null`. */
export async function findReservationByClientRequestId(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  clientRequestId: string,
): Promise<Reservation | null> {
  const rows = await tx
    .select()
    .from(roomReservations)
    .where(
      and(
        eq(roomReservations.businessUnitId, businessUnitId),
        eq(roomReservations.clientRequestId, clientRequestId),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? rowToReservation(row) : null;
}

/** Set a reservation's status together with the history that records it. */
export async function writeReservationStatus(
  tx: TenantTx,
  id: RoomReservationId,
  status: ReservationStatus,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(roomReservations)
    .set({ status, metadata, updatedAt: sql`now()` })
    .where(eq(roomReservations.id, id));
}

/** Replace a reservation's `metadata`. **The caller holds the reservation's row.** */
export async function writeReservationMetadata(
  tx: TenantTx,
  id: RoomReservationId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(roomReservations)
    .set({ metadata, updatedAt: sql`now()` })
    .where(eq(roomReservations.id, id));
}

/**
 * The stays of a business unit that ended with something still to
 * invoice: checked out, and marked so when they were (see
 * `LEFT_UNPAID_KEY`). Oldest check-out first.
 */
export async function listStaysLeftUnpaid(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<ReservationDetails[]> {
  const rows = await selectDetails(tx)
    .where(
      and(
        eq(roomReservations.businessUnitId, businessUnitId),
        eq(roomReservations.status, 'checked-out'),
        sql`${roomReservations.metadata} ? ${LEFT_UNPAID_KEY}`,
      ),
    )
    .orderBy(asc(roomReservations.checkedOutAt), asc(roomReservations.number));
  return rows.map(toDetails);
}

/** Move a reservation to another room. **The caller holds the venue's booking lock.** */
export async function writeReservationRoom(
  tx: TenantTx,
  id: RoomReservationId,
  roomId: RoomId,
): Promise<void> {
  await tx
    .update(roomReservations)
    .set({ roomId, updatedAt: sql`now()` })
    .where(eq(roomReservations.id, id));
}

/**
 * Change a reservation's dates, and its room where the new nights take
 * it to another. **The caller holds the venue's booking lock and has
 * found the room free.** Throws on the exclusion constraint if it is
 * not, and on the trigger of migration 0008 for a stay that is over or
 * an arrival moved after check-in.
 */
export async function writeReservationDates(
  tx: TenantTx,
  id: RoomReservationId,
  data: { arrival: Date; departure: Date; roomId: RoomId; metadata: Record<string, unknown> },
): Promise<void> {
  await tx
    .update(roomReservations)
    .set({ ...data, updatedAt: sql`now()` })
    .where(eq(roomReservations.id, id));
}

/**
 * Give a reservation that has not arrived another room type, rate plan,
 * room and price per night. **The caller holds the venue's booking
 * lock.** The room is of the type (a foreign key says so), and the
 * database refuses the write for a reservation that has a check-in or
 * is over (`room_reservations_terms_fixed_after_check_in`).
 */
export async function writeReservationTerms(
  tx: TenantTx,
  id: RoomReservationId,
  data: {
    roomTypeId: RoomTypeId;
    ratePlanId: RatePlanId;
    roomId: RoomId;
    rate: Money;
    metadata: Record<string, unknown>;
  },
): Promise<void> {
  await tx
    .update(roomReservations)
    .set({
      roomTypeId: data.roomTypeId,
      ratePlanId: data.ratePlanId,
      roomId: data.roomId,
      rateAmount: data.rate.amount,
      metadata: data.metadata,
      updatedAt: sql`now()`,
    })
    .where(eq(roomReservations.id, id));
}

/**
 * Correct the guest of a reservation: only the fields given.
 * **The caller holds the reservation's row.**
 */
export async function writeReservationGuest(
  tx: TenantTx,
  id: RoomReservationId,
  fields: Partial<UpdatableReservationFields>,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(roomReservations)
    .set({ ...fields, metadata, updatedAt: sql`now()` })
    .where(eq(roomReservations.id, id));
}

/**
 * Check a guest in: the reservation is `in-house` in this room from
 * this moment. **The caller holds the venue's booking lock.** Throws on
 * `room_reservations_one_guest_per_room` if a guest is in the room, and
 * on the exclusion constraint if the room is held.
 */
export async function writeCheckIn(
  tx: TenantTx,
  id: RoomReservationId,
  data: { roomId: RoomId; at: Date; metadata: Record<string, unknown> },
): Promise<void> {
  await tx
    .update(roomReservations)
    .set({
      status: 'in-house',
      roomId: data.roomId,
      checkedInAt: data.at,
      metadata: data.metadata,
      updatedAt: sql`now()`,
    })
    .where(eq(roomReservations.id, id));
}

/** Check a guest out: the reservation is `checked-out` from this moment. */
export async function writeCheckOut(
  tx: TenantTx,
  id: RoomReservationId,
  data: { at: Date; metadata: Record<string, unknown> },
): Promise<void> {
  await tx
    .update(roomReservations)
    .set({
      status: 'checked-out',
      checkedOutAt: data.at,
      metadata: data.metadata,
      updatedAt: sql`now()`,
    })
    .where(eq(roomReservations.id, id));
}

/** The reservation whose guest is in this room now, or `null`. At most one: a unique index says so. */
export async function findGuestInRoom(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  roomId: RoomId,
): Promise<Reservation | null> {
  const rows = await tx
    .select()
    .from(roomReservations)
    .where(
      and(
        eq(roomReservations.businessUnitId, businessUnitId),
        eq(roomReservations.roomId, roomId),
        eq(roomReservations.status, 'in-house'),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? rowToReservation(row) : null;
}

/**
 * The reservations that hold a room of this business unit now or
 * later: those with a night on or after `from` (`departure` is after
 * `from`), **and every guest who is in the house**, also one whose
 * departure date has passed. For the room board, for emptying a room,
 * and for refusing to take a room out of use that is still held.
 */
export async function listHoldsFrom(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  from: Date,
  roomId?: RoomId,
): Promise<Reservation[]> {
  const rows = await tx
    .select()
    .from(roomReservations)
    .where(
      and(
        eq(roomReservations.businessUnitId, businessUnitId),
        inArray(roomReservations.status, [...HOLDING_STATUSES]),
        or(gt(roomReservations.departure, from), eq(roomReservations.status, 'in-house')),
        ...(roomId === undefined ? [] : [eq(roomReservations.roomId, roomId)]),
      ),
    )
    .orderBy(asc(roomReservations.arrival), asc(roomReservations.id));
  return rows.map(rowToReservation);
}

/** The exclusion constraint that refuses a room held twice for one night. */
export function isDoubleHoldViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23P01' && r.constraint_name === 'room_reservations_no_double_hold';
}

/** The unique index that refuses a second guest in a room. */
export function isOneGuestPerRoomViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'room_reservations_one_guest_per_room';
}

/** The unique index that stops a racing copy of the same request. */
export function isReservationRequestRaceViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'room_reservations_unit_request_unique';
}

// ---------------------------------------------------------------------------
// Reading reservations with the names a screen shows beside them.
// ---------------------------------------------------------------------------

/** A reservation with its room, type and rate plan by name. */
export type ReservationDetails = {
  readonly reservation: Reservation;
  readonly roomNumber: string;
  readonly roomTypeName: string;
  readonly ratePlanName: string;
};

const detailsColumns = {
  reservation: roomReservations,
  roomNumber: rooms.number,
  roomTypeName: roomTypes.name,
  ratePlanName: roomRatePlans.name,
};

function selectDetails(tx: TenantTx) {
  // Inner joins: the three foreign keys say each of them exists.
  return tx
    .select(detailsColumns)
    .from(roomReservations)
    .innerJoin(rooms, eq(rooms.id, roomReservations.roomId))
    .innerJoin(roomTypes, eq(roomTypes.id, roomReservations.roomTypeId))
    .innerJoin(roomRatePlans, eq(roomRatePlans.id, roomReservations.ratePlanId));
}

type DetailsRow = Awaited<ReturnType<typeof selectDetails>>[number];
const toDetails = (row: DetailsRow): ReservationDetails => ({
  reservation: rowToReservation(row.reservation),
  roomNumber: row.roomNumber,
  roomTypeName: row.roomTypeName,
  ratePlanName: row.ratePlanName,
});

/** One reservation of this business unit with its names, or `null`. */
export async function findReservationDetails(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: RoomReservationId,
): Promise<ReservationDetails | null> {
  const rows = await selectDetails(tx)
    .where(and(eq(roomReservations.id, id), eq(roomReservations.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? toDetails(row) : null;
}

/**
 * `from` and `to` are calendar dates, both inclusive: a reservation is
 * listed when it touches the range, that is, departs on or after `from`
 * and arrives on or before `to`. Either may be left out.
 */
export type ReservationListFilters = {
  from?: Date;
  to?: Date;
  statuses?: readonly ReservationStatus[];
};

export type ReservationCursor = { arrival: string; id: RoomReservationId };
export type ReservationPage = {
  reservations: readonly ReservationDetails[];
  nextCursor: ReservationCursor | null;
};

/**
 * The reservations of one business unit that touch a range of dates,
 * forward-paginated per ADR 0014 and ordered by `(arrival, id)`.
 * Cancelled reservations and no-shows are listed too unless `statuses`
 * says otherwise: a reservation has no "inactive".
 */
export async function listReservations(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  filters: ReservationListFilters,
  cursor: ReservationCursor | null,
  limit: number,
): Promise<ReservationPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listReservations: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }
  const conditions: SQL[] = [eq(roomReservations.businessUnitId, businessUnitId)];
  if (filters.from !== undefined) conditions.push(gte(roomReservations.departure, filters.from));
  if (filters.to !== undefined) conditions.push(lte(roomReservations.arrival, filters.to));
  if (filters.statuses !== undefined && filters.statuses.length > 0) {
    conditions.push(inArray(roomReservations.status, [...filters.statuses]));
  }
  if (cursor !== null) {
    conditions.push(
      sql`(${roomReservations.arrival}, ${roomReservations.id}) > (${cursor.arrival}::date, ${cursor.id})`,
    );
  }

  const rows = await selectDetails(tx)
    .where(and(...conditions))
    .orderBy(asc(roomReservations.arrival), asc(roomReservations.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows[pageRows.length - 1];
  return {
    reservations: pageRows.map(toDetails),
    nextCursor:
      hasMore && last
        ? { arrival: last.reservation.arrival.toISOString().slice(0, 10), id: last.reservation.id }
        : null,
  };
}

/**
 * The Croatian letters and what a search reads them as. **Paired with
 * the index of migration 0010**, which is built on
 * `translate(lower(guest_name), marked, plain)`: the planner uses the
 * index only while the query's expression is that very one. Change both
 * together, in a new migration. The upper-case letters are listed so
 * that the fold does not depend on how the database lower-cases them.
 */
export const GUEST_NAME_FOLD = { marked: 'čćžšđČĆŽŠĐ', plain: 'cczsdcczsd' } as const;

/** Lower case, and the Croatian letters without their marks. The two lists are written into the statement, not bound: they are constants of ours, and the index is matched on them. */
const folded = (value: SQL | typeof roomReservations.guestName): SQL =>
  sql`translate(lower(${value}), ${sql.raw(`'${GUEST_NAME_FOLD.marked}'`)}, ${sql.raw(`'${GUEST_NAME_FOLD.plain}'`)})`;

/** `\`, `%` and `_` as themselves inside a LIKE pattern. The financial module has the same three lines; a module may not import another's code. */
const escapeLike = (input: string): string => input.replace(/\\/g, '\\\\').replace(/[_%]/g, '\\$&');

/**
 * Every reservation of one business unit that a search finds, whatever
 * its dates or status, the newest arrival first, forward-paginated per
 * ADR 0014 on `(arrival, id)` descending
 * (docs/modules/accommodation.md, "What can be read").
 *
 * A reservation is found when the words are part of the guest's name
 * (letter case and the marks of `č ć đ š ž` ignored), or name its
 * number ("R-00369", "369"), or are its room's number.
 *
 * `search` must be trimmed and within its bounds; the HTTP layer sees
 * to that. **It reads guests' names: the caller is the reception.**
 */
export async function searchReservations(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  search: string,
  cursor: ReservationCursor | null,
  limit: number,
): Promise<ReservationPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`searchReservations: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }
  if (
    search !== search.trim() ||
    search.length < RESERVATION_SEARCH_MIN_LENGTH ||
    search.length > RESERVATION_SEARCH_MAX_LENGTH
  ) {
    throw new Error('searchReservations: the search is not trimmed or not within its bounds');
  }

  const pattern = `%${escapeLike(search)}%`;
  const matches: SQL[] = [
    sql`${folded(roomReservations.guestName)} like ${folded(sql`${pattern}`)}`,
    sql`lower(${rooms.number}) = lower(${search})`,
  ];
  const number = reservationNumberIn(search);
  if (number !== null) matches.push(eq(roomReservations.number, number));

  const conditions: SQL[] = [
    eq(roomReservations.businessUnitId, businessUnitId),
    sql`(${sql.join(matches, sql` or `)})`,
  ];
  if (cursor !== null) {
    conditions.push(
      sql`(${roomReservations.arrival}, ${roomReservations.id}) < (${cursor.arrival}::date, ${cursor.id})`,
    );
  }

  const rows = await selectDetails(tx)
    .where(and(...conditions))
    .orderBy(desc(roomReservations.arrival), desc(roomReservations.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows[pageRows.length - 1];
  return {
    reservations: pageRows.map(toDetails),
    nextCursor:
      hasMore && last
        ? { arrival: last.reservation.arrival.toISOString().slice(0, 10), id: last.reservation.id }
        : null,
  };
}

// ---------------------------------------------------------------------------
// The front desk, and one room's stays.
// ---------------------------------------------------------------------------

/**
 * Everything the front desk lists for a day, in one read: the
 * reservations whose guest is due (not come yet, `arrival` on or before
 * `today`, a night still left), and everyone who is in the house. By
 * room in door-number order, then by number.
 */
export async function listFrontDesk(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  today: Date,
): Promise<ReservationDetails[]> {
  const rows = await selectDetails(tx)
    .where(
      and(
        eq(roomReservations.businessUnitId, businessUnitId),
        or(
          eq(roomReservations.status, 'in-house'),
          and(
            inArray(roomReservations.status, [...EXPECTED_STATUSES]),
            lte(roomReservations.arrival, today),
            gt(roomReservations.departure, today),
          ),
        ),
      ),
    )
    .orderBy(sql`char_length(${rooms.number})`, rooms.number, asc(roomReservations.number));
  return rows.map(toDetails);
}

/**
 * The stays whose guests may still have to be entered or reported: every
 * stay that is in the house, and those checked out at or after `since`.
 * The one that checked in first comes first: it is closest to the day
 * the law gives.
 */
export async function listStaysSince(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  since: Date,
): Promise<ReservationDetails[]> {
  const rows = await selectDetails(tx)
    .where(
      and(
        eq(roomReservations.businessUnitId, businessUnitId),
        or(
          eq(roomReservations.status, 'in-house'),
          and(
            eq(roomReservations.status, 'checked-out'),
            gte(roomReservations.checkedOutAt, since),
          ),
        ),
      ),
    )
    .orderBy(asc(roomReservations.checkedInAt), asc(roomReservations.number));
  return rows.map(toDetails);
}

/**
 * The arrival dates of the reservations of a business unit that are
 * still expected (`booked`, `confirmed`) although their arrival is
 * before `today`: nobody checked them in or marked them a no-show.
 */
export async function listOverdueArrivals(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  today: Date,
): Promise<Date[]> {
  const rows = await tx
    .select({ arrival: roomReservations.arrival })
    .from(roomReservations)
    .where(
      and(
        eq(roomReservations.businessUnitId, businessUnitId),
        inArray(roomReservations.status, [...EXPECTED_STATUSES]),
        lt(roomReservations.arrival, today),
      ),
    )
    .orderBy(asc(roomReservations.arrival));
  return rows.map((row) => row.arrival);
}

/**
 * The stays of a business unit that may have a night from `from` to
 * `to`: every one in the house, and those checked out at or after the
 * day before `from` that arrived by `to`. The caller counts the nights
 * (`countRoomNights`); a few too many here cost nothing.
 */
export async function listStaysTouching(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  from: Date,
  to: Date,
): Promise<
  {
    status: Reservation['status'];
    arrival: Date;
    departure: Date;
    checkedOutAt: Date | null;
    /** The fixed price per night, VAT included. */
    rate: Money;
  }[]
> {
  const rows = await tx
    .select({
      status: roomReservations.status,
      arrival: roomReservations.arrival,
      departure: roomReservations.departure,
      checkedOutAt: roomReservations.checkedOutAt,
      rateAmount: roomReservations.rateAmount,
      rateCurrency: roomReservations.rateCurrency,
    })
    .from(roomReservations)
    .where(
      and(
        eq(roomReservations.businessUnitId, businessUnitId),
        lte(roomReservations.arrival, to),
        or(
          eq(roomReservations.status, 'in-house'),
          and(
            eq(roomReservations.status, 'checked-out'),
            gte(roomReservations.checkedOutAt, new Date(from.getTime() - 86_400_000)),
          ),
        ),
      ),
    );
  return rows.map(({ rateAmount, rateCurrency, ...row }) => ({
    ...row,
    status: parseReservationStatus(row.status),
    rate: money(rateAmount, parseCurrencyFromDb(rateCurrency, 'room_reservations.rate_currency')),
  }));
}

/**
 * Every reservation of a business unit, in any status, whose stay
 * touches the nights from `from` to `to` (arrival by `to`, departure
 * after `from`), and every one still in the house. For the revenue
 * figures, which count stays, the books and what was lost.
 */
export async function listReservationsForRevenue(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  from: Date,
  to: Date,
): Promise<Reservation[]> {
  const rows = await tx
    .select()
    .from(roomReservations)
    .where(
      and(
        eq(roomReservations.businessUnitId, businessUnitId),
        or(
          and(lte(roomReservations.arrival, to), gt(roomReservations.departure, from)),
          eq(roomReservations.status, 'in-house'),
        ),
      ),
    );
  return rows.map(rowToReservation);
}

/**
 * The moments of every check-in and check-out of a business unit at or
 * after `since`. The caller counts those that fall on the venue's day:
 * which moment belongs to which calendar date is the time zone's
 * business, and is not asked of the database.
 */
export async function listStayMomentsSince(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  since: Date,
): Promise<{ checkedInAt: Date | null; checkedOutAt: Date | null }[]> {
  return tx
    .select({
      checkedInAt: roomReservations.checkedInAt,
      checkedOutAt: roomReservations.checkedOutAt,
    })
    .from(roomReservations)
    .where(
      and(
        eq(roomReservations.businessUnitId, businessUnitId),
        or(gte(roomReservations.checkedInAt, since), gte(roomReservations.checkedOutAt, since)),
      ),
    );
}

/**
 * The stays of one room, newest arrival first: its reservations that
 * arrive on or before `arrivalUpTo`, without those cancelled and the
 * no-shows, which never were stays.
 */
export async function listStaysOfRoom(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  roomId: RoomId,
  arrivalUpTo: Date,
  limit: number,
): Promise<Reservation[]> {
  const rows = await tx
    .select()
    .from(roomReservations)
    .where(
      and(
        eq(roomReservations.businessUnitId, businessUnitId),
        eq(roomReservations.roomId, roomId),
        notInArray(roomReservations.status, ['cancelled', 'no-show']),
        lte(roomReservations.arrival, arrivalUpTo),
      ),
    )
    .orderBy(desc(roomReservations.arrival), desc(roomReservations.number))
    .limit(limit);
  return rows.map(rowToReservation);
}
