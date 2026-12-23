import type { BusinessUnitId, FoundItemId, RoomId, RoomReservationId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { and, desc, eq, gte, isNotNull, or, sql } from 'drizzle-orm';
import {
  type FoundItem,
  type FoundItemOutcome,
  type UpdatableFoundItemFields,
  rowToFoundItem,
} from '../../domain/found-item.js';
import { foundItems } from '../db/tables/found-items.js';
import { housekeepingTasks } from '../db/tables/housekeeping-tasks.js';
import { roomReservations } from '../db/tables/room-reservations.js';
import { rooms } from '../db/tables/rooms.js';

/** An item of a business unit by its id, or `null`: also for an item of another venue. */
export async function findFoundItemById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: FoundItemId,
): Promise<FoundItem | null> {
  const rows = await tx
    .select()
    .from(foundItems)
    .where(and(eq(foundItems.id, id), eq(foundItems.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToFoundItem(row) : null;
}

/** The same, with the row locked until the transaction ends: two changes to one item happen in turn. */
export async function lockFoundItemById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: FoundItemId,
): Promise<FoundItem | null> {
  const rows = await tx
    .select()
    .from(foundItems)
    .where(and(eq(foundItems.id, id), eq(foundItems.businessUnitId, businessUnitId)))
    .limit(1)
    .for('update');
  const row = rows[0];
  return row ? rowToFoundItem(row) : null;
}

/** The item a request of the venue registered, or `null`. */
export async function findFoundItemByClientRequestId(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  clientRequestId: string,
): Promise<FoundItem | null> {
  const rows = await tx
    .select()
    .from(foundItems)
    .where(
      and(
        eq(foundItems.businessUnitId, businessUnitId),
        eq(foundItems.clientRequestId, clientRequestId),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? rowToFoundItem(row) : null;
}

/** The unique index that stops a racing copy of the request that registers an item. */
export function isFoundItemRequestRaceViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'found_items_client_request_unique';
}

export async function insertFoundItem(
  tx: TenantTx,
  data: {
    tenantId: string;
    businessUnitId: BusinessUnitId;
    description: string;
    roomId: RoomId | null;
    reservationId: RoomReservationId | null;
    storage: string;
    foundAt: Date;
    foundBy: string;
    clientRequestId: string;
  },
): Promise<FoundItem> {
  const inserted = await tx.insert(foundItems).values(data).returning();
  const row = inserted[0];
  if (!row) throw new Error('insertFoundItem: returning() yielded no row');
  return rowToFoundItem(row);
}

/** Correct an item's words. **The caller holds the item's row** and has seen that it is still kept. */
export async function writeFoundItemWords(
  tx: TenantTx,
  id: FoundItemId,
  fields: Partial<UpdatableFoundItemFields>,
): Promise<FoundItem> {
  const updated = await tx
    .update(foundItems)
    .set({ ...fields, updatedAt: sql`now()` })
    .where(eq(foundItems.id, id))
    .returning();
  const row = updated[0];
  if (!row) throw new Error(`writeFoundItemWords: item ${id} is not there`);
  return rowToFoundItem(row);
}

/** End an item. **The caller holds the item's row** and has seen that it is still kept. */
export async function writeFoundItemClosing(
  tx: TenantTx,
  id: FoundItemId,
  closing: { outcome: FoundItemOutcome; at: Date; by: string; note: string | null },
): Promise<FoundItem> {
  const updated = await tx
    .update(foundItems)
    .set({
      status: closing.outcome,
      closedAt: closing.at,
      closedBy: closing.by,
      closingNote: closing.note,
      updatedAt: sql`now()`,
    })
    .where(eq(foundItems.id, id))
    .returning();
  const row = updated[0];
  if (!row) throw new Error(`writeFoundItemClosing: item ${id} is not there`);
  return rowToFoundItem(row);
}

/**
 * The stay that last left a room, or `null` for a room no stay has
 * left. Two records say that a stay left a room, and the later one
 * counts:
 *
 *   - a guest **checked out** of it: the reservation holds the room and
 *     the moment;
 *   - a guest in the house was **moved out** of it: the reservation now
 *     holds another room, and only the cleaning task written for the
 *     room they left names them.
 *
 * A check-out writes such a task too, unless the room already had a
 * clean waiting (said to be dirty by hand while the guest was in it);
 * then the task names nobody, which is why the reservation is asked as
 * well.
 */
export async function findLastStayThatLeftRoom(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  roomId: RoomId,
): Promise<RoomReservationId | null> {
  const [task] = await tx
    .select({ reservationId: housekeepingTasks.reservationId, at: housekeepingTasks.createdAt })
    .from(housekeepingTasks)
    .where(
      and(
        eq(housekeepingTasks.businessUnitId, businessUnitId),
        eq(housekeepingTasks.roomId, roomId),
        isNotNull(housekeepingTasks.reservationId),
      ),
    )
    .orderBy(desc(housekeepingTasks.createdAt), desc(housekeepingTasks.id))
    .limit(1);
  const [departure] = await tx
    .select({ reservationId: roomReservations.id, at: roomReservations.checkedOutAt })
    .from(roomReservations)
    .where(
      and(
        eq(roomReservations.businessUnitId, businessUnitId),
        eq(roomReservations.roomId, roomId),
        isNotNull(roomReservations.checkedOutAt),
      ),
    )
    .orderBy(desc(roomReservations.checkedOutAt), desc(roomReservations.id))
    .limit(1);

  const movedOut = task?.reservationId ?? null;
  const checkedOut = departure?.reservationId ?? null;
  if (movedOut === null || task === undefined) return checkedOut;
  if (checkedOut === null || departure === undefined || departure.at === null) return movedOut;
  // The same stay, usually. Otherwise whoever left later.
  return departure.at.getTime() >= task.at.getTime() ? checkedOut : movedOut;
}

/** An item with what a list says of its room and its stay. */
export type FoundItemRow = {
  readonly item: FoundItem;
  readonly roomNumber: string | null;
  /** The stay's number and when its guest checked out, if they have. */
  readonly stay: { readonly number: number; readonly checkedOutAt: Date | null } | null;
};

const listed = (tx: TenantTx) =>
  tx
    .select({
      item: foundItems,
      roomNumber: rooms.number,
      stayNumber: roomReservations.number,
      stayCheckedOutAt: roomReservations.checkedOutAt,
    })
    .from(foundItems)
    .leftJoin(rooms, eq(rooms.id, foundItems.roomId))
    .leftJoin(roomReservations, eq(roomReservations.id, foundItems.reservationId));

type ListedRow = Awaited<ReturnType<typeof listed>>[number];
const toFoundItemRow = (row: ListedRow): FoundItemRow => ({
  item: rowToFoundItem(row.item),
  roomNumber: row.roomNumber,
  stay:
    row.stayNumber === null ? null : { number: row.stayNumber, checkedOutAt: row.stayCheckedOutAt },
});

/**
 * A venue's list: every item still kept, whatever its age, and those
 * that ended since `closedSince`, the newest found first.
 */
export async function listFoundItemRows(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  closedSince: Date,
): Promise<FoundItemRow[]> {
  const rows = await listed(tx)
    .where(
      and(
        eq(foundItems.businessUnitId, businessUnitId),
        or(eq(foundItems.status, 'stored'), gte(foundItems.closedAt, closedSince)),
      ),
    )
    .orderBy(desc(foundItems.foundAt), desc(foundItems.id));
  return rows.map(toFoundItemRow);
}

/** Every item that names one stay, whatever its age, the newest found first. */
export async function listFoundItemRowsOfStay(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  reservationId: RoomReservationId,
): Promise<FoundItemRow[]> {
  const rows = await listed(tx)
    .where(
      and(
        eq(foundItems.businessUnitId, businessUnitId),
        eq(foundItems.reservationId, reservationId),
      ),
    )
    .orderBy(desc(foundItems.foundAt), desc(foundItems.id));
  return rows.map(toFoundItemRow);
}

/** One item the way a list has it. `null` when it is not the venue's. */
export async function findFoundItemRow(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: FoundItemId,
): Promise<FoundItemRow | null> {
  const rows = await listed(tx)
    .where(and(eq(foundItems.businessUnitId, businessUnitId), eq(foundItems.id, id)))
    .limit(1);
  const row = rows[0];
  return row ? toFoundItemRow(row) : null;
}
