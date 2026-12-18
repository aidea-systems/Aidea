import { type Database, getServiceModeDb, getUserModeDb } from '@bi/db';

/**
 * Three Database clients for integration tests, as in packages/financial:
 *  - `userDb`       connects as `app_user`; RLS enforced.
 *  - `serviceDb`    connects as `app_service`; bypasses RLS.
 *  - `superuserDb`  connects as the superuser (DATABASE_URL); used for the
 *                   DELETEs the application roles are not granted (ADR 0009).
 *
 * Requires the environment to be sourced before `pnpm test`:
 *   `set -a; source .env; set +a; pnpm test`
 */
export type TestDbClients = {
  userDb: Database;
  serviceDb: Database;
  superuserDb: Database;
};

export function getTestDbClients(): TestDbClients {
  const userDbUrl = process.env.SUPABASE_USER_MODE_DB_URL;
  const serviceDbUrl = process.env.SUPABASE_SERVICE_MODE_DB_URL;
  const superuserDbUrl = process.env.DATABASE_URL;
  if (!userDbUrl || !serviceDbUrl || !superuserDbUrl) {
    throw new Error(
      'Integration tests require SUPABASE_USER_MODE_DB_URL, SUPABASE_SERVICE_MODE_DB_URL, and DATABASE_URL. ' +
        'Run `pnpm supabase:start`, source .env, then re-run.',
    );
  }
  return {
    userDb: getUserModeDb({ databaseUrl: userDbUrl }),
    serviceDb: getServiceModeDb({ databaseUrl: serviceDbUrl }),
    superuserDb: getServiceModeDb({ databaseUrl: superuserDbUrl }),
  };
}
