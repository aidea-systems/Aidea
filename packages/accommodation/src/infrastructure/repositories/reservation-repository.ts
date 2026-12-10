import type {
  BusinessUnitId,
  Money,
  RatePlanId,
  RoomId,
  RoomReservationId,
  RoomTypeId,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, asc, eq, gt, gte, inArray, lte, max, sql } from 'drizzle-orm';
import {
  HOLDING_STATUSES,
  type Reservation,
  type ReservationStatus,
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
 * The reservations that hold a room of this business unit for a night
 * on or after `from`: `departure` is after `from`. For the room board,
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
        gt(roomReservations.departure, from),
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
