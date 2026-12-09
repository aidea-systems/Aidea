import type { BusinessUnitId, DiningAreaId } from '@bi/core';
import type { diningAreas } from '../infrastructure/db/tables/dining-areas.js';

/**
 * Longest allowed area name. Paired with the DB CHECK
 * `dining_areas_name_check` in migration 0000 (ADR 0012).
 */
export const DINING_AREA_NAME_MAX_LENGTH = 60;

/**
 * Domain shape of a DiningArea row: a part of a venue that holds
 * tables. See docs/modules/table-service.md.
 *
 * `businessUnitId` is create-only. `name` is stored trimmed; callers
 * trim at their boundary. `sortOrder` is a whole number from 0; lower
 * comes first.
 */
export type DiningArea = {
  readonly id: DiningAreaId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly name: string;
  readonly sortOrder: number;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** The fields `updateDiningArea` may change (ADR 0013). `metadata` replaces wholesale. */
export type UpdatableDiningAreaFields = {
  name: string;
  sortOrder: number;
  metadata: Record<string, unknown>;
};

export function rowToDiningArea(row: typeof diningAreas.$inferSelect): DiningArea {
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    name: row.name,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
