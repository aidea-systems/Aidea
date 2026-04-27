import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

/**
 * Runs Drizzle migrations against the configured database.
 *
 * Migrations connect as the Postgres superuser (`DATABASE_URL`) — not via
 * `app_service` — because they need to create tables, manage RLS policies,
 * and grant privileges, all of which require ownership semantics that
 * BYPASSRLS alone doesn't cover. ADR 0010 intentionally separates role
 * creation (scripts/bootstrap-roles.sql) from schema migrations.
 */

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run migrations');
  }

  const client = postgres(databaseUrl, { max: 1, prepare: false });
  const db = drizzle(client);

  console.info('Running migrations...');
  await migrate(db, {
    migrationsFolder: './src/infrastructure/db/migrations',
    migrationsSchema: 'app',
    migrationsTable: '__drizzle_migrations',
  });

  console.info('Migrations complete.');
  await client.end();
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
