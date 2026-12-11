import type { ModuleDefinition } from '@bi/core';

/** The module's key, as it stands in a business unit's switches and in route paths. */
export const ACCOMMODATION_MODULE_KEY = 'accommodation';

/**
 * The accommodation module's entry in the module registry (ADR 0018).
 *
 * Switchable: on or off per business unit. Depends on `org` because
 * rooms and reservations belong to a business unit, on `financial`
 * because a guest's bill reads the rates of its tax classes, and on
 * `till` because a paid bill's invoice is a receipt of the till (ADR
 * 0025, decision 1). So a venue has the till on, and the catalog the
 * till needs, before it can have accommodation. See
 * docs/modules/accommodation.md and ADR 0024.
 */
export const accommodationModule: ModuleDefinition = {
  key: ACCOMMODATION_MODULE_KEY,
  alwaysOn: false,
  dependsOn: ['till', 'org', 'financial'],
};
