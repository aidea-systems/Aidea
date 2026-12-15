import type { BusinessUnitId, RoomReservationId, StayGuestId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { type GuestParticulars, type StayGuest, rowToStayGuest } from '../../domain/stay-guest.js';
import { stayGuests } from '../db/tables/stay-guests.js';

export type StayGuestInsertData = GuestParticulars & {
  tenantId: string;
  businessUnitId: BusinessUnitId;
  reservationId: RoomReservationId;
  createdBy: string;
};

/** Store a guest. **The caller holds the reservation's row.** */
export async function insertStayGuest(tx: TenantTx, data: StayGuestInsertData): Promise<StayGuest> {
  const inserted = await tx.insert(stayGuests).values(data).returning();
  const row = inserted[0];
  if (!row) throw new Error('insertStayGuest: returning() yielded no row');
  return rowToStayGuest(row);
}

/** One guest of a reservation, standing or removed. */
export async function findStayGuest(
  tx: TenantTx,
  reservationId: RoomReservationId,
  id: StayGuestId,
): Promise<StayGuest | null> {
  const rows = await tx
    .select()
    .from(stayGuests)
    .where(and(eq(stayGuests.id, id), eq(stayGuests.reservationId, reservationId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToStayGuest(row) : null;
}

/** The guests that stand on a stay, in the order they were entered. */
export async function listStandingGuests(
  tx: TenantTx,
  reservationId: RoomReservationId,
): Promise<StayGuest[]> {
  const rows = await tx
    .select()
    .from(stayGuests)
    .where(and(eq(stayGuests.reservationId, reservationId), isNull(stayGuests.removedAt)))
    .orderBy(asc(stayGuests.createdAt), asc(stayGuests.id));
  return rows.map(rowToStayGuest);
}

/** Write the given particulars of a guest. An empty change writes nothing. */
export async function updateStayGuestRow(
  tx: TenantTx,
  id: StayGuestId,
  fields: Partial<GuestParticulars>,
): Promise<StayGuest> {
  const change = Object.keys(fields).length === 0 ? {} : { ...fields, updatedAt: sql`now()` };
  const rows =
    Object.keys(change).length === 0
      ? await tx.select().from(stayGuests).where(eq(stayGuests.id, id)).limit(1)
      : await tx.update(stayGuests).set(change).where(eq(stayGuests.id, id)).returning();
  const row = rows[0];
  if (!row) throw new Error(`updateStayGuestRow: no stay guest ${id}`);
  return rowToStayGuest(row);
}

/** Mark a standing guest as removed. `removed_at` is the database's clock; it is compared with nothing. */
export async function markStayGuestRemoved(
  tx: TenantTx,
  id: StayGuestId,
  removedBy: string,
): Promise<void> {
  await tx
    .update(stayGuests)
    .set({ removedAt: sql`now()`, removedBy, updatedAt: sql`now()` })
    .where(and(eq(stayGuests.id, id), isNull(stayGuests.removedAt)));
}

/** The unique index that keeps one document from being entered twice on a stay. */
export function isStayGuestDocumentViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'stay_guests_one_document_per_stay';
}

/**
 * Record what came back for a guest's arrival. Accepted: the moment,
 * and the error cleared. Anything else: the attempt counted and the
 * reason kept. Written only while the arrival is not yet accepted, so a
 * late answer to a report sent twice changes nothing.
 */
export async function recordArrivalReport(
  tx: TenantTx,
  id: StayGuestId,
  outcome: { mode: string; error: string | null },
): Promise<void> {
  await tx
    .update(stayGuests)
    .set({
      registrationMode: outcome.mode,
      arrivalReportAttempts: sql`${stayGuests.arrivalReportAttempts} + 1`,
      arrivalReportError: outcome.error,
      ...(outcome.error === null ? { arrivalReportedAt: sql`now()` } : {}),
      updatedAt: sql`now()`,
    })
    .where(and(eq(stayGuests.id, id), isNull(stayGuests.arrivalReportedAt)));
}

/**
 * The same for a departure. **Accepted also erases the document number**
 * (ADR 0027, decision 3): the hotel has no further use for it.
 */
export async function recordDepartureReport(
  tx: TenantTx,
  id: StayGuestId,
  outcome: { mode: string; error: string | null },
): Promise<void> {
  await tx
    .update(stayGuests)
    .set({
      registrationMode: outcome.mode,
      departureReportAttempts: sql`${stayGuests.departureReportAttempts} + 1`,
      departureReportError: outcome.error,
      ...(outcome.error === null
        ? { departureReportedAt: sql`now()`, documentNumber: null, documentErasedAt: sql`now()` }
        : {}),
      updatedAt: sql`now()`,
    })
    .where(and(eq(stayGuests.id, id), isNull(stayGuests.departureReportedAt)));
}

/**
 * A correction of a guest whose arrival was accepted and who has not
 * departed: the arrival is sent again, whole, as eVisitor asks of a
 * change. After the departure the report is closed and is not reopened.
 */
export async function reopenArrivalReport(tx: TenantTx, id: StayGuestId): Promise<void> {
  await tx
    .update(stayGuests)
    .set({ arrivalReportedAt: null, arrivalReportError: null, updatedAt: sql`now()` })
    .where(and(eq(stayGuests.id, id), isNull(stayGuests.departureReportedAt)));
}

/**
 * Per stay of a venue: how many guests stand on it, how many of them
 * have no accepted arrival, and how many have no accepted departure.
 */
export async function countGuestsAndReports(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<
  Map<string, { standing: number; arrivalsOpen: number; departuresOpen: number; refused: number }>
> {
  const rows = await tx
    .select({
      reservationId: stayGuests.reservationId,
      standing: sql<number>`count(*)::int`,
      arrivalsOpen: sql<number>`count(*) filter (where ${stayGuests.arrivalReportedAt} is null)::int`,
      departuresOpen: sql<number>`count(*) filter (where ${stayGuests.departureReportedAt} is null)::int`,
      // A report tried and not accepted: the register said no, or could not be reached.
      refused: sql<number>`(count(*) filter (where ${stayGuests.arrivalReportedAt} is null and ${stayGuests.arrivalReportError} is not null) + count(*) filter (where ${stayGuests.departureReportedAt} is null and ${stayGuests.departureReportError} is not null))::int`,
    })
    .from(stayGuests)
    .where(and(eq(stayGuests.businessUnitId, businessUnitId), isNull(stayGuests.removedAt)))
    .groupBy(stayGuests.reservationId);
  return new Map(
    rows.map((row) => [
      row.reservationId,
      {
        standing: row.standing,
        arrivalsOpen: row.arrivalsOpen,
        departuresOpen: row.departuresOpen,
        refused: row.refused,
      },
    ]),
  );
}
