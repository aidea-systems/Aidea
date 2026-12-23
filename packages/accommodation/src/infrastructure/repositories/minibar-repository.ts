import type {
  BusinessUnitId,
  LegalEntityId,
  MinibarItemId,
  Money,
  RoomId,
  RoomReservationId,
  TaxClassId,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, desc, eq, inArray, max, sql } from 'drizzle-orm';
import {
  type MinibarCheck,
  type MinibarItem,
  type UpdatableMinibarItemFields,
  rowToMinibarCheck,
  rowToMinibarItem,
} from '../../domain/minibar.js';
import { minibarChecks, minibarItems } from '../db/tables/minibar.js';

/** Insert an item after the venue's last one, unless a place is given. Throws on `minibar_items_unit_name_unique`. */
export async function insertMinibarItem(
  tx: TenantTx,
  data: {
    tenantId: string;
    businessUnitId: BusinessUnitId;
    legalEntityId: LegalEntityId;
    name: string;
    price: Money;
    sortOrder?: number;
  },
): Promise<MinibarItem> {
  const { price, sortOrder, ...rest } = data;
  const [last] = await tx
    .select({ order: max(minibarItems.sortOrder) })
    .from(minibarItems)
    .where(eq(minibarItems.businessUnitId, data.businessUnitId));
  const inserted = await tx
    .insert(minibarItems)
    .values({
      ...rest,
      priceAmount: price.amount,
      priceCurrency: price.currency,
      sortOrder: sortOrder ?? (last?.order ?? -1) + 1,
    })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error('insertMinibarItem: returning() yielded no row');
  return rowToMinibarItem(row);
}

/** An item of this business unit, active or not, with its row locked. */
export async function lockMinibarItemById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: MinibarItemId,
): Promise<MinibarItem | null> {
  const rows = await tx
    .select()
    .from(minibarItems)
    .where(and(eq(minibarItems.id, id), eq(minibarItems.businessUnitId, businessUnitId)))
    .limit(1)
    .for('update');
  const row = rows[0];
  return row ? rowToMinibarItem(row) : null;
}

/** Write what changes of an item. **The caller holds its row.** */
export async function writeMinibarItem(
  tx: TenantTx,
  id: MinibarItemId,
  change: Partial<UpdatableMinibarItemFields> & {
    taxClassId?: TaxClassId | null;
    isActive?: boolean;
    metadata?: Record<string, unknown>;
  },
): Promise<MinibarItem> {
  const { price, isActive, ...rest } = change;
  const updated = await tx
    .update(minibarItems)
    .set({
      ...rest,
      ...(price === undefined ? {} : { priceAmount: price.amount, priceCurrency: price.currency }),
      ...(isActive === undefined ? {} : { isActive, deactivatedAt: isActive ? null : sql`now()` }),
      updatedAt: sql`now()`,
    })
    .where(eq(minibarItems.id, id))
    .returning();
  const row = updated[0];
  if (!row) throw new Error(`writeMinibarItem: item ${id} is not there`);
  return rowToMinibarItem(row);
}

const violates = (e: unknown, constraint: string): boolean => {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === constraint;
};
export const isMinibarItemNameUniqueViolation = (e: unknown): boolean =>
  violates(e, 'minibar_items_unit_name_unique');
/** The unique index that stops a racing copy of the request that records a check. */
export const isMinibarCheckRequestRaceViolation = (e: unknown): boolean =>
  violates(e, 'minibar_checks_client_request_unique');

/** A venue's items in the order they are offered. Not paged: a minibar is small. */
export async function listMinibarItemRows(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  options: { includeInactive?: boolean; ids?: readonly MinibarItemId[] } = {},
): Promise<MinibarItem[]> {
  const conditions: SQL[] = [eq(minibarItems.businessUnitId, businessUnitId)];
  if (!options.includeInactive) conditions.push(eq(minibarItems.isActive, true));
  if (options.ids !== undefined) {
    if (options.ids.length === 0) return [];
    conditions.push(inArray(minibarItems.id, [...options.ids]));
  }
  const rows = await tx
    .select()
    .from(minibarItems)
    .where(and(...conditions))
    .orderBy(minibarItems.sortOrder, minibarItems.name, minibarItems.id);
  return rows.map(rowToMinibarItem);
}

export async function insertMinibarCheck(
  tx: TenantTx,
  data: {
    tenantId: string;
    businessUnitId: BusinessUnitId;
    roomId: RoomId;
    reservationId: RoomReservationId;
    pieces: number;
    checkedAt: Date;
    checkedBy: string;
    clientRequestId: string;
  },
): Promise<MinibarCheck> {
  const inserted = await tx.insert(minibarChecks).values(data).returning();
  const row = inserted[0];
  if (!row) throw new Error('insertMinibarCheck: returning() yielded no row');
  return rowToMinibarCheck(row);
}

export async function findMinibarCheckByClientRequestId(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  clientRequestId: string,
): Promise<MinibarCheck | null> {
  const rows = await tx
    .select()
    .from(minibarChecks)
    .where(
      and(
        eq(minibarChecks.businessUnitId, businessUnitId),
        eq(minibarChecks.clientRequestId, clientRequestId),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? rowToMinibarCheck(row) : null;
}

/** The checks of these stays, the newest first. */
export async function listMinibarChecksOfStays(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  reservationIds: readonly RoomReservationId[],
): Promise<MinibarCheck[]> {
  if (reservationIds.length === 0) return [];
  const rows = await tx
    .select()
    .from(minibarChecks)
    .where(
      and(
        eq(minibarChecks.businessUnitId, businessUnitId),
        inArray(minibarChecks.reservationId, [...reservationIds]),
      ),
    )
    .orderBy(desc(minibarChecks.checkedAt), desc(minibarChecks.id));
  return rows.map(rowToMinibarCheck);
}
