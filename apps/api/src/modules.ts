import { catalogMigrations, catalogModule } from '@bi/catalog';
import { createModuleRegistry } from '@bi/core';
import { type ModuleMigrations, orderModuleMigrations } from '@bi/db';
import { financialMigrations, financialModule } from '@bi/financial';
import { type Preset, orgMigrations, orgModule, validatePresets } from '@bi/org';
import { tillMigrations, tillModule } from '@bi/till';

/**
 * The one place that lists every module in the system (ADR 0018).
 *
 * Adding a module means adding its definition to the registry below and,
 * if it owns tables, its migrations to `moduleMigrations`. Registration
 * order does not matter: the registry sorts by declared dependencies and
 * throws at import time, so the process refuses to boot, if they are
 * missing, circular or otherwise inconsistent.
 */
export const moduleRegistry = createModuleRegistry([
  financialModule,
  orgModule,
  catalogModule,
  tillModule,
]);

/** Every module's migrations, in dependency order, for `pnpm db:migrate`. */
export const moduleMigrations: readonly ModuleMigrations[] = orderModuleMigrations(moduleRegistry, [
  financialMigrations,
  orgMigrations,
  catalogMigrations,
  tillMigrations,
]);

/**
 * The starting set of modules for each industry, switched on when a
 * business unit of that industry is created. See "Preset" in
 * docs/modules/org.md.
 *
 * The list lives here and not in the org module because it names modules
 * that depend on org.
 *
 * A venue that sells over a counter starts with `catalog` (what it
 * sells) and `till` (ringing it up). A hotel has no use for either and
 * starts with nothing. The presets grow as `table-service` and the
 * hotel's modules are built. A unit created before a module was added
 * to its preset does not gain it by itself; it is switched on for that
 * unit.
 *
 * Checked against the registry and the list of industries at import
 * time; a list that is invalid, or that leaves an industry without a
 * preset, throws, so the process refuses to boot.
 */
export const presets: readonly Preset[] = [
  { key: 'hotel', name: 'Hotel', modules: [] },
  { key: 'cafe', name: 'Cafe', modules: ['catalog', 'till'] },
  { key: 'restaurant', name: 'Restaurant', modules: ['catalog', 'till'] },
  { key: 'nightclub', name: 'Night club', modules: ['catalog', 'till'] },
];
validatePresets(moduleRegistry, presets);
