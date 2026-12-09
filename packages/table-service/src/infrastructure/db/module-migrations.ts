import { fileURLToPath } from 'node:url';
import { type ModuleMigrations, journalTableFor } from '@bi/db';
import { TABLE_SERVICE_MODULE_KEY } from '../../module.js';

/**
 * The table-service module's migrations, for the runner in `@bi/db`
 * (ADR 0018).
 *
 * The folder is resolved from the package root, three levels up from this
 * file. That is the same distance whether this runs from `src/` (tsx) or
 * from `dist/` (built), and the SQL files only exist under `src/`.
 */
export const tableServiceMigrations: ModuleMigrations = {
  moduleKey: TABLE_SERVICE_MODULE_KEY,
  migrationsFolder: fileURLToPath(
    new URL('../../../src/infrastructure/db/migrations', import.meta.url),
  ),
  journalTable: journalTableFor(TABLE_SERVICE_MODULE_KEY),
};
