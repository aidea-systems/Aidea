import type { ModuleDefinition } from '@bi/core';

/** The module's key, as it stands in a business unit's switches and in route paths. */
export const TABLE_SERVICE_MODULE_KEY = 'table-service';

/**
 * The table-service module's entry in the module registry (ADR 0018).
 *
 * Switchable: on or off per business unit. Depends on `till` (which
 * issues the receipt when a table pays), on `catalog` (what is ordered)
 * and on `org` (where, and by whom). See docs/modules/table-service.md
 * and ADR 0023.
 */
export const tableServiceModule: ModuleDefinition = {
  key: TABLE_SERVICE_MODULE_KEY,
  alwaysOn: false,
  dependsOn: ['till', 'catalog', 'org'],
};
