import { fileURLToPath } from 'node:url';
import { type ModuleMigrations, journalTableFor } from '@bi/db';
import { ACCOMMODATION_MODULE_KEY } from '../../module.js';

/**
 * The accommodation module's migrations, for the runner in `@bi/db`
 * (ADR 0018).
 *
 * The folder is resolved from the package root, three levels up from this
 * file. That is the same distance whether this runs from `src/` (tsx) or
 * from `dist/` (built), and the SQL files only exist under `src/`.
 */
export const accommodationMigrations: ModuleMigrations = {
  moduleKey: ACCOMMODATION_MODULE_KEY,
  migrationsFolder: fileURLToPath(
    new URL('../../../src/infrastructure/db/migrations', import.meta.url),
  ),
  journalTable: journalTableFor(ACCOMMODATION_MODULE_KEY),
};
