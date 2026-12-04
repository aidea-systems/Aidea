import { runMigrations } from '@bi/db';

/**
 * CLI entry for the financial module's migrations (`pnpm db:migrate`).
 *
 * The runner itself lives in `@bi/db` (ADR 0018). This script supplies
 * what is specific to this module: its migrations folder and its journal
 * table. That journal, `app.__drizzle_migrations`, predates per-module
 * journals and keeps its original name; the same folder also holds the
 * migrations that created the `app` schema and the control-plane tables.
 *
 * Connects as the Postgres superuser (`DATABASE_URL`), not `app_service`.
 * `@bi/db` must be built before this runs (`pnpm build`).
 */

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run migrations');
  }

  console.info('Running migrations...');
  await runMigrations({
    databaseUrl,
    migrationsFolder: './src/infrastructure/db/migrations',
    migrationsTable: '__drizzle_migrations',
  });
  console.info('Migrations complete.');
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
