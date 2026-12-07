import { createModuleRegistry } from '@bi/core';
import type { Preset } from '../../src/index.js';

/**
 * A registry and preset list for tests. They stand in for modules that
 * are planned but not built: `catalog`, `till` (needs catalog) and
 * `table-service` (needs till). Only the keys and dependencies matter
 * here; nothing is implemented behind them.
 *
 * The presets differ on purpose from the real ones in
 * `apps/api/src/modules.ts`, so that every case has an industry to use:
 * `hotel` switches nothing on, `cafe` two modules, `restaurant` three.
 */
export const fixtureRegistry = createModuleRegistry([
  { key: 'financial', alwaysOn: true, dependsOn: [] },
  { key: 'org', alwaysOn: true, dependsOn: ['financial'] },
  { key: 'catalog', alwaysOn: false, dependsOn: ['org'] },
  { key: 'till', alwaysOn: false, dependsOn: ['catalog', 'financial', 'org'] },
  { key: 'table-service', alwaysOn: false, dependsOn: ['till'] },
]);

export const fixturePresets: readonly Preset[] = [
  { key: 'hotel', name: 'Hotel', modules: [] },
  { key: 'cafe', name: 'Cafe', modules: ['catalog', 'till'] },
  // Listed out of dependency order on purpose: applying a preset must sort.
  { key: 'restaurant', name: 'Restaurant', modules: ['table-service', 'till', 'catalog'] },
  { key: 'nightclub', name: 'Night club', modules: ['catalog', 'till'] },
];
