import { type Database, getServiceModeDb, getUserModeDb } from '../../src/index.js';

/**
 * Three Database clients for integration tests:
 *  - `userDb`       — connects as `app_user`; RLS enforced. Most tests run
 *                     queries through this client wrapped in
 *                     `withExplicitTenant` to validate tenant isolation.
 *  - `serviceDb`    — connects as `app_service`; bypasses RLS. Used for
 *                     cross-tenant fixture setup and verification.
 *  - `superuserDb`  — connects as the superuser (DATABASE_URL). Used for
 *                     DDL operations or DELETEs that the service role
 *                     cannot perform (per ADR 0009 / migration grants).
 *
 * Requires environment to be sourced before `pnpm test`:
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
