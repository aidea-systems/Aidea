import type { ModuleDefinition } from '@bi/core';

/** The till's module key. Also the `sourceModule` of its ledger entries. */
export const TILL_MODULE_KEY = 'till';

/**
 * The till module's entry in the module registry (ADR 0018).
 *
 * Switchable: on or off per business unit. Depends on `catalog` (what
 * is sold), on `org` (where, and by whom) and on `financial` (tax
 * classes, cash registers, the ledger). See docs/modules/till.md.
 */
export const tillModule: ModuleDefinition = {
  key: TILL_MODULE_KEY,
  alwaysOn: false,
  dependsOn: ['catalog', 'org', 'financial'],
};
