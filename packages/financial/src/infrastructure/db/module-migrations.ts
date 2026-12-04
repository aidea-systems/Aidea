import { fileURLToPath } from 'node:url';
import type { ModuleMigrations } from '@bi/db';

/**
 * The financial module's migrations, for the runner in `@bi/db` (ADR 0018).
 *
 * The journal table keeps its original name, `__drizzle_migrations`,
 * rather than `journalTableFor('financial')`: it was created before
 * journals were per module, and existing databases already hold its rows.
 * The same folder also contains the migrations that created the `app`
 * schema and the control-plane tables, so this module always runs first.
 *
 * The folder is resolved from the package root, three levels up from this
 * file. That is the same distance whether this runs from `src/` (tsx) or
 * from `dist/` (built), and the SQL files only exist under `src/`.
 */
export const financialMigrations: ModuleMigrations = {
  moduleKey: 'financial',
  migrationsFolder: fileURLToPath(
    new URL('../../../src/infrastructure/db/migrations', import.meta.url),
  ),
  journalTable: '__drizzle_migrations',
};
