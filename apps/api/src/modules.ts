import { createModuleRegistry } from '@bi/core';
import { type ModuleMigrations, orderModuleMigrations } from '@bi/db';
import { financialMigrations, financialModule } from '@bi/financial';
import { type Preset, orgMigrations, orgModule, validatePresets } from '@bi/org';

/**
 * The one place that lists every module in the system (ADR 0018).
 *
 * Adding a module means adding its definition to the registry below and,
 * if it owns tables, its migrations to `moduleMigrations`. Registration
 * order does not matter: the registry sorts by declared dependencies and
 * throws at import time, so the process refuses to boot, if they are
 * missing, circular or otherwise inconsistent.
 */
export const moduleRegistry = createModuleRegistry([financialModule, orgModule]);

/** Every module's migrations, in dependency order, for `pnpm db:migrate`. */
export const moduleMigrations: readonly ModuleMigrations[] = orderModuleMigrations(moduleRegistry, [
  financialMigrations,
  orgMigrations,
]);

/**
 * Starting sets of modules for a type of business ("cafe/bar",
 * "restaurant"), applied when a business unit is created. See "Preset"
 * in docs/modules/org.md.
 *
 * The list lives here and not in the org module because it names modules
 * that depend on org. It is empty for now: no switchable module exists
 * yet. `cafe-bar` and `restaurant` arrive together with `catalog` and
 * `till`.
 *
 * Checked against the registry at import time; an invalid list throws,
 * so the process refuses to boot.
 */
export const presets: readonly Preset[] = [];
validatePresets(moduleRegistry, presets);
