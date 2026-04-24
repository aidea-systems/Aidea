import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createDbClient } from './client.js';

/**
 * Runs Drizzle migrations against the configured database.
 *
 * Uses the service-role connection because migrations need to bypass RLS
 * and create schemas/tables. This is the one place where bypassing RLS
 * is correct by design.
 */

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run migrations');
  }

  const { client, db } = createDbClient({
    databaseUrl,
    mode: 'service',
    maxConnections: 1,
  });

  console.info('Running migrations...');
  await migrate(db, {
    migrationsFolder: './src/infrastructure/db/migrations',
    migrationsSchema: 'app',
    migrationsTable: '__drizzle_migrations',
  });

  console.info('Migrations complete.');
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
