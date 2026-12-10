import { type BusinessUnitId, type Money, type RoomTypeId, money } from '@bi/core';
import type { roomTypes } from '../infrastructure/db/tables/room-types.js';
import { parseCurrencyFromDb } from './currency.js';

/**
 * Longest allowed room type name. Paired with the DB CHECK
 * `room_types_name_check` in migration 0000 (ADR 0012).
 */
export const ROOM_TYPE_NAME_MAX_LENGTH = 80;

/**
 * Most people a room type may sleep. Paired with the DB CHECK
 * `room_types_capacity_check` in migration 0000 (ADR 0012).
 */
export const ROOM_TYPE_CAPACITY_MAX = 20;

/**
 * Domain shape of a RoomType row: a kind of room a venue lets. See
 * docs/modules/accommodation.md.
 *
 * `rate` is the price of one night for the room, VAT included
 * (ADR 0024, decision 5). `businessUnitId` is create-only.
 */
export type RoomType = {
  readonly id: RoomTypeId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly name: string;
  readonly capacity: number;
  readonly rate: Money;
  readonly sortOrder: number;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** The fields `updateRoomType` may change (ADR 0013). `metadata` replaces wholesale. */
export type UpdatableRoomTypeFields = {
  name: string;
  capacity: number;
  rate: Money;
  sortOrder: number;
  metadata: Record<string, unknown>;
};

export function rowToRoomType(row: typeof roomTypes.$inferSelect): RoomType {
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    name: row.name,
    capacity: row.capacity,
    rate: money(row.rateAmount, parseCurrencyFromDb(row.rateCurrency, 'room_types.rate_currency')),
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
