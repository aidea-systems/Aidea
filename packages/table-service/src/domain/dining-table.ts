import type { BusinessUnitId, DiningAreaId, DiningTableId } from '@bi/core';
import type { diningTables } from '../infrastructure/db/tables/dining-tables.js';

/**
 * Longest allowed table label. Paired with the DB CHECK
 * `dining_tables_label_check` in migration 0000 (ADR 0012).
 */
export const DINING_TABLE_LABEL_MAX_LENGTH = 20;

/**
 * Most seats a table may have. Paired with the DB CHECK
 * `dining_tables_seats_check` in migration 0000 (ADR 0012).
 */
export const DINING_TABLE_SEATS_MAX = 99;

/**
 * Domain shape of a DiningTable row: a table a guest sits at. See
 * docs/modules/table-service.md.
 *
 * `businessUnitId` is create-only. `label` is what the staff call the
 * table ("5", "T2"), stored trimmed. `seats` is a whole number from 1.
 */
export type DiningTable = {
  readonly id: DiningTableId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly diningAreaId: DiningAreaId;
  readonly label: string;
  readonly seats: number;
  readonly sortOrder: number;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** The fields `updateDiningTable` may change (ADR 0013). `metadata` replaces wholesale. */
export type UpdatableDiningTableFields = {
  diningAreaId: DiningAreaId;
  label: string;
  seats: number;
  sortOrder: number;
  metadata: Record<string, unknown>;
};

export function rowToDiningTable(row: typeof diningTables.$inferSelect): DiningTable {
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    diningAreaId: row.diningAreaId,
    label: row.label,
    seats: row.seats,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
