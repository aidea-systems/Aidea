import { createModuleRegistry } from '@bi/core';
import type { Preset } from '../../src/index.js';

/**
 * A registry and preset list for tests. No switchable module exists in
 * the real system yet, so these stand in for the ones that are planned:
 * `catalog`, `till` (needs catalog) and `table-service` (needs till).
 * Only the keys and dependencies matter here; nothing is implemented
 * behind them.
 */
export const fixtureRegistry = createModuleRegistry([
  { key: 'financial', alwaysOn: true, dependsOn: [] },
  { key: 'org', alwaysOn: true, dependsOn: ['financial'] },
  { key: 'catalog', alwaysOn: false, dependsOn: ['org'] },
  { key: 'till', alwaysOn: false, dependsOn: ['catalog', 'financial', 'org'] },
  { key: 'table-service', alwaysOn: false, dependsOn: ['till'] },
]);

export const fixturePresets: readonly Preset[] = [
  { key: 'cafe-bar', name: 'Cafe / bar', modules: ['catalog', 'till'] },
  // Listed out of dependency order on purpose: applying a preset must sort.
  { key: 'restaurant', name: 'Restaurant', modules: ['table-service', 'till', 'catalog'] },
];
