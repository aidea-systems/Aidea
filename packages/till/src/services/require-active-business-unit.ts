import { type BusinessUnitId, type Result, err, ok } from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { BusinessUnitLookup, BusinessUnitSummary } from '@bi/org-api';
import type { BusinessUnitGateError } from '@bi/till-api';

// Defined in `@bi/till-api`, because a module that has the till issue a
// receipt for it is refused for the same reasons.
export type { BusinessUnitGateError };

/**
 * The check every till write starts with: the business unit exists in
 * the caller's tenant and is active. A closed venue sells nothing and
 * its till setup is read-only.
 *
 * Returns the unit's summary, which carries the legal entity, the time
 * zone and the hour the business day starts.
 *
 * Whether the till module is switched on for the unit is not checked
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
