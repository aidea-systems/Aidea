import { createModuleRegistry } from '@bi/core';
import { type ModuleMigrations, orderModuleMigrations } from '@bi/db';
import { financialMigrations, financialModule } from '@bi/financial';
import { orgMigrations, orgModule } from '@bi/org';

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
