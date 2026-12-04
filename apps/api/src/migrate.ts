import { runAllMigrations } from '@bi/db';
import { moduleMigrations } from './modules.js';

/**
 * CLI entry for database migrations (`pnpm db:migrate`).
 *
 * Lives in the composition root because this is the one place that knows
 * every module. The runner is in `@bi/db`; each module exports its own
 * folder and journal table, and `./modules.ts` puts them in the module
 * registry's dependency order (ADR 0018).
 *
 * Connects as the Postgres superuser (`DATABASE_URL`), not `app_service`.
 * The workspace packages must be built before this runs (`pnpm build`).
 */

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run migrations');
  }

  console.info('Running migrations...');
  await runAllMigrations({
    databaseUrl,
    modules: moduleMigrations,
    onModuleStart: (module) => console.info(`  ${module.moduleKey}`),
  });
  console.info('Migrations complete.');
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
