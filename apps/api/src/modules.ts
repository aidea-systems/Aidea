import { accommodationMigrations, accommodationModule } from '@bi/accommodation';
import { catalogMigrations, catalogModule } from '@bi/catalog';
import { createModuleRegistry } from '@bi/core';
import { type ModuleMigrations, orderModuleMigrations } from '@bi/db';
import { financialMigrations, financialModule } from '@bi/financial';
import { type Preset, orgMigrations, orgModule, validatePresets } from '@bi/org';
import { tableServiceMigrations, tableServiceModule } from '@bi/table-service';
import { tasksMigrations, tasksModule } from '@bi/tasks';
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
  tableServiceModule,
  accommodationModule,
  tasksModule,
]);

/** Every module's migrations, in dependency order, for `pnpm db:migrate`. */
export const moduleMigrations: readonly ModuleMigrations[] = orderModuleMigrations(moduleRegistry, [
  financialMigrations,
  orgMigrations,
  catalogMigrations,
  tillMigrations,
  tableServiceMigrations,
  accommodationMigrations,
  tasksMigrations,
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
 * sells) and `till` (ringing it up). A cafe and a restaurant also
 * serve tables and start with `table-service`; a night club sells at
 * the bar and has it switched on if it wants it. A hotel lets rooms
 * and starts with `accommodation`, and with `till` and `catalog`
 * because a guest's invoice is a receipt of the till, issued at the
 * reception's own register (ADR 0025); its bar and its restaurant are
 * outlets, venues of their own with presets of their own. A hotel
 * also starts with `tasks`: a guest's request goes from the reception
 * to housekeeping as a task (ADR 0028). The other industries gain it
 * when their Tasks screen is connected. The presets
 * grow as more modules are built. A unit created before a module was added to its
 * preset does not gain it by itself; it is switched on for that unit.
 *
 * Checked against the registry and the list of industries at import
 * time; a list that is invalid, or that leaves an industry without a
 * preset, throws, so the process refuses to boot.
 */
export const presets: readonly Preset[] = [
  { key: 'hotel', name: 'Hotel', modules: ['catalog', 'till', 'accommodation', 'tasks'] },
  { key: 'cafe', name: 'Cafe', modules: ['catalog', 'till', 'table-service'] },
  { key: 'restaurant', name: 'Restaurant', modules: ['catalog', 'till', 'table-service'] },
  { key: 'nightclub', name: 'Night club', modules: ['catalog', 'till'] },
];
validatePresets(moduleRegistry, presets);
