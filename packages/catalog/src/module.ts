import type { ModuleDefinition } from '@bi/core';

/**
 * The catalog module's entry in the module registry (ADR 0018).
 *
 * Switchable: on or off per business unit. Depends on `org` because an
 * article belongs to a business unit, and on `financial` because an
 * article names a tax class. See docs/modules/catalog.md.
 */
export const catalogModule: ModuleDefinition = {
  key: 'catalog',
  alwaysOn: false,
  dependsOn: ['org', 'financial'],
};
