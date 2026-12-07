import type { LegalEntityId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import {
  type BusinessUnit,
  type BusinessUnitCursor,
  type BusinessUnitListFilters,
  MAX_LIST_LIMIT,
  listBusinessUnits,
} from '@bi/org';

/**
 * Every business unit of the tenant (or of one legal entity), active or
 * not, ordered by name. For the routes that need the whole set at once:
 * the overview and the organization. The list is paged; a tenant has a
 * handful of units, so this is normally one query.
 */
export async function listAllBusinessUnits(
  tx: TenantTx,
  legalEntityId: LegalEntityId | null,
): Promise<BusinessUnit[]> {
  const filters: BusinessUnitListFilters = { includeInactive: true };
  if (legalEntityId !== null) filters.legalEntityId = legalEntityId;

  const all: BusinessUnit[] = [];
  let cursor: BusinessUnitCursor | null = null;
  do {
    const page = await listBusinessUnits(tx, filters, cursor, MAX_LIST_LIMIT);
    all.push(...page.businessUnits);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return all;
}
