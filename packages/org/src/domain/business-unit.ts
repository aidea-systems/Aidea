import type { BusinessUnitId, LegalEntityId } from '@bi/core';
import type { businessUnits } from '../infrastructure/db/tables/business-units.js';

/**
 * Longest allowed business unit name. Paired with the DB CHECK
 * `business_units_name_check` in migration 0000; see the comment there
 * for what changing it involves (ADR 0012).
 */
export const BUSINESS_UNIT_NAME_MAX_LENGTH = 120;

/**
 * Domain shape of a BusinessUnit row. See docs/modules/org.md.
 *
 * `legalEntityId` is create-only: it is absent from
 * `UpdatableBusinessUnitFields`, so the type system keeps
 * `updateBusinessUnit` from changing it.
 *
 * `name` is stored trimmed. Callers trim at their boundary (the HTTP
 * layer does); the DB CHECK rejects a name that still has surrounding
 * whitespace.
 */
export type BusinessUnit = {
  readonly id: BusinessUnitId;
  readonly tenantId: string;
  readonly legalEntityId: LegalEntityId;
  readonly name: string;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * The exact set of fields `updateBusinessUnit` may change, per ADR 0013.
 * `metadata` replaces wholesale; it is not merged.
 */
export type UpdatableBusinessUnitFields = {
  name: string;
  metadata: Record<string, unknown>;
};

/**
 * Row to domain mapper. The branded column types already brand `id` and
 * `legalEntityId`, and the table declares `metadata` as an untyped
 * record, so nothing needs casting here.
 */
export function rowToBusinessUnit(row: typeof businessUnits.$inferSelect): BusinessUnit {
  return {
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    name: row.name,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
