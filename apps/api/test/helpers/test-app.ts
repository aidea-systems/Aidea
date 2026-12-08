import { type Database, getServiceModeDb, getUserModeDb } from '@bi/db';
import type { FastifyInstance } from 'fastify';
import { type BuildAppOptions, buildApp } from '../../src/build-app.js';
import { createJwtVerifier } from '../../src/http/auth/verify-jwt.js';
import { TEST_JWT_SECRET, TEST_SUPABASE_URL } from './sign-jwt.js';

/**
 * Boots the API via the same composition path as production
 * (`buildApp`), with two differences:
 *  - The JWT verifier is configured with the test-only secret, so tests
 *    sign their own tokens with it.
 *  - BI_DEV_AUTH_BYPASS is forced empty so the real auth path runs.
 *
 * `overrides.modules` replaces the module registry and preset list, for
 * suites that need switchable modules before any real one exists.
 * `overrides.clock` replaces the clock, for suites that test something
 * time-dependent (PIN lockouts) by moving time instead of waiting.
 * `overrides.fiscalization` replaces the till's fiscalization, for
 * suites that need it to fail.
 *
 * Returns the app and both DB clients for fixture setup.
 */
export async function buildTestApp(
  overrides: Pick<BuildAppOptions, 'modules' | 'clock' | 'fiscalization'> = {},
): Promise<{
  app: FastifyInstance;
  serviceDb: Database;
  userDb: Database;
  superuserDb: Database;
}> {
  // Force the bypass off for the integration tests' duration. main.ts's
  // boot guard is unaffected because we don't go through main() here.
  // The middleware compares against the literal '1', so any other value
  // (including the empty string) leaves the real auth path running.
  process.env.BI_DEV_AUTH_BYPASS = '';

  const userDbUrl = process.env.SUPABASE_USER_MODE_DB_URL;
  const serviceDbUrl = process.env.SUPABASE_SERVICE_MODE_DB_URL;
  // DATABASE_URL is the superuser connection used by migrations. The RLS
  // fixture needs CREATE on schema `app`, which app_service does not have.
  const superuserDbUrl = process.env.DATABASE_URL;
  if (!userDbUrl || !serviceDbUrl || !superuserDbUrl) {
    throw new Error(
      'Integration tests require SUPABASE_USER_MODE_DB_URL, SUPABASE_SERVICE_MODE_DB_URL, and DATABASE_URL. ' +
        'Run `pnpm supabase:start` and source .env, then re-run the tests.',
    );
  }

  const userDb = getUserModeDb({ databaseUrl: userDbUrl });
  const serviceDb = getServiceModeDb({ databaseUrl: serviceDbUrl });
  // Superuser-backed Database for DDL-only operations in test fixtures.
  const superuserDb = getServiceModeDb({ databaseUrl: superuserDbUrl });

  const jwtVerifier = createJwtVerifier({
    supabaseUrl: TEST_SUPABASE_URL,
    jwtSecret: TEST_JWT_SECRET,
  });

  const app = await buildApp({ serviceDb, userDb, jwtVerifier, ...overrides });
  return { app, serviceDb, userDb, superuserDb };
}
