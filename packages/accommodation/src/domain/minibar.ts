import {
  type BusinessUnitId,
  type MinibarCheckId,
  type MinibarItemId,
  type Money,
  type RoomId,
  type RoomReservationId,
  type TaxClassId,
  money,
} from '@bi/core';
import type { minibarChecks, minibarItems } from '../infrastructure/db/tables/minibar.js';
import { parseCurrencyFromDb } from './currency.js';

/** Paired with the DB CHECK `minibar_items_name_check` in migration 0013 (ADR 0012). */
export const MINIBAR_ITEM_NAME_MAX_LENGTH = 60;
/** The most of one item that is recorded at once. Two digits, so a charge's description holds it. */
export const MINIBAR_QUANTITY_MAX = 99;
/** For how many days after a check-out what is found in the room is still charged to that stay (ours, ADR 0025). */
export const MINIBAR_LATE_DAYS = 3;

/** Something the minibar offers (docs/modules/accommodation.md, "The minibar"). */
export type MinibarItem = {
  readonly id: MinibarItemId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly name: string;
  /** For one piece, VAT included. */
  readonly price: Money;
  /** Its own tax class; `null` for the minibar's of the bill settings. */
  readonly taxClassId: TaxClassId | null;
  readonly sortOrder: number;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** What `updateMinibarItem` may change (ADR 0013). The tax class has an operation of its own. */
export type UpdatableMinibarItemFields = { name: string; price: Money; sortOrder: number };

/** That someone looked into a stay's minibar. */
export type MinibarCheck = {
  readonly id: MinibarCheckId;
  readonly businessUnitId: BusinessUnitId;
  readonly roomId: RoomId;
  readonly reservationId: RoomReservationId;
  /** How many pieces were used; zero for nothing. */
  readonly pieces: number;
  readonly checkedAt: Date;
  readonly checkedBy: string;
};

export function rowToMinibarItem(row: typeof minibarItems.$inferSelect): MinibarItem {
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    name: row.name,
    price: money(
      row.priceAmount,
      parseCurrencyFromDb(row.priceCurrency, 'minibar_items.price_currency'),
    ),
    taxClassId: row.taxClassId,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function rowToMinibarCheck(row: typeof minibarChecks.$inferSelect): MinibarCheck {
  return {
    id: row.id,
    businessUnitId: row.businessUnitId,
    roomId: row.roomId,
    reservationId: row.reservationId,
    pieces: row.pieces,
    checkedAt: row.checkedAt,
    checkedBy: row.checkedBy,
  };
}

/** What a charge for an item says on the bill: "Minibar: Beer × 2". */
export const minibarChargeDescription = (name: string, quantity: number): string =>
  quantity === 1 ? `Minibar: ${name}` : `Minibar: ${name} × ${quantity}`;
