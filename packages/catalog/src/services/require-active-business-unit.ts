import { type BusinessUnitId, type Result, err, ok } from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { BusinessUnitLookup, BusinessUnitSummary } from '@bi/org-api';

export type BusinessUnitGateError =
  | { kind: 'BusinessUnitNotFound'; businessUnitId: BusinessUnitId }
  | { kind: 'BusinessUnitInactive'; businessUnitId: BusinessUnitId };

/**
 * The check every catalog write starts with: the business unit exists in
 * the caller's tenant and is active. A closed venue's catalog is
 * read-only (docs/modules/catalog.md).
 *
 * Returns the unit's summary, which carries the legal entity the
 * article services need.
 *
 * Whether the catalog module is switched on for the unit is not checked
 * here. That is the API guard's job, before any of this runs.
 */
export async function requireActiveBusinessUnit(
  tx: TenantTx,
  businessUnits: BusinessUnitLookup,
  businessUnitId: BusinessUnitId,
): Promise<Result<BusinessUnitSummary, BusinessUnitGateError>> {
  const unit = await businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) {
    return err({ kind: 'BusinessUnitNotFound', businessUnitId });
  }
  if (!unit.isActive) {
    return err({ kind: 'BusinessUnitInactive', businessUnitId });
  }
  return ok(unit);
}
