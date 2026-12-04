import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

export type RunMigrationsOptions = {
  /**
   * Superuser connection string. Migrations create tables, manage RLS
   * policies and grant privileges, which need ownership semantics that
   * `app_service`'s BYPASSRLS alone doesn't cover. ADR 0010 keeps role
   * creation (scripts/bootstrap-roles.sql) separate from migrations.
   */
  databaseUrl: string;
  /** Folder holding one module's SQL files and its `meta/_journal.json`. */
  migrationsFolder: string;
  /** That module's journal table inside the `app` schema (ADR 0018). */
  migrationsTable: string;
};

/**
 * Applies one module's Drizzle migrations.
 *
 * Opens its own single connection and always closes it. Does not log and
 * does not read the environment; the calling CLI script does both.
 */
export async function runMigrations(opts: RunMigrationsOptions): Promise<void> {
  const client = postgres(opts.databaseUrl, { max: 1, prepare: false });
  try {
    await migrate(drizzle(client), {
      migrationsFolder: opts.migrationsFolder,
      // All business tables, and every journal table, live in `app` (ADR 0006).
      migrationsSchema: 'app',
      migrationsTable: opts.migrationsTable,
    });
  } finally {
    await client.end();
  }
}
