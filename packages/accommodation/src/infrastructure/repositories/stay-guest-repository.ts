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

/** How many guests stand on each of the given stays. A stay with none is absent. */
export async function countStandingGuests(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<Map<string, number>> {
  const rows = await tx
    .select({ reservationId: stayGuests.reservationId, guests: sql<number>`count(*)::int` })
    .from(stayGuests)
    .where(and(eq(stayGuests.businessUnitId, businessUnitId), isNull(stayGuests.removedAt)))
    .groupBy(stayGuests.reservationId);
  return new Map(rows.map((row) => [row.reservationId, row.guests]));
}
