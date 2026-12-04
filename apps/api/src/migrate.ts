import { type ModuleMigrations, runAllMigrations } from '@bi/db';
import { financialMigrations } from '@bi/financial';

/**
 * CLI entry for database migrations (`pnpm db:migrate`).
 *
 * Lives in the composition root because this is the one place that knows
 * every module. The runner is in `@bi/db`; each module exports its own
 * folder and journal table (ADR 0018).
 *
 * Connects as the Postgres superuser (`DATABASE_URL`), not `app_service`.
 * The workspace packages must be built before this runs (`pnpm build`).
 */

/**
 * Every module that owns tables, in dependency order: a module comes
 * after every module its tables reference. `financial` is first; its
 * folder also creates the `app` schema and the control-plane tables.
 *
 * To add a module's migrations, export a `ModuleMigrations` from the
 * module and append it here after its dependencies.
 */
const MODULE_MIGRATIONS: readonly ModuleMigrations[] = [financialMigrations];

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run migrations');
  }

  console.info('Running migrations...');
  await runAllMigrations({
    databaseUrl,
    modules: MODULE_MIGRATIONS,
    onModuleStart: (module) => console.info(`  ${module.moduleKey}`),
  });
  console.info('Migrations complete.');
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
