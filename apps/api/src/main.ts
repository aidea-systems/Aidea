import { getServiceModeDb, getUserModeDb } from '@bi/db';
import { buildApp } from './build-app.js';
import {
  FISCALIZATION_MODE_ENV,
  createFiscalization,
  fiscalizationModeFromEnv,
} from './fiscalization.js';
import {
  GUEST_REGISTRATION_MODE_ENV,
  createGuestRegistration,
  guestRegistrationModeFromEnv,
} from './guest-registration.js';
import { createJwtVerifier } from './http/auth/verify-jwt.js';
import { moduleRegistry } from './modules.js';

/**
 * API bootstrap.
 *
 * Reads env, builds the JWT verifier and the two DB clients (user-mode and
 * service-mode per ADR 0010), wires Fastify via the shared `buildApp`
 * factory, and listens. Tests reuse `buildApp` directly for in-process
 * exercising of the same composition path.
 */

function assertSafeBootMode(): void {
  // Production must never run with the dev-mode auth bypass enabled.
  // Both gates are checked again at request time inside the middleware
  // (defense in depth), but refusing to boot makes the misconfiguration
  // impossible to reach in the first place.
  if (process.env.NODE_ENV === 'production' && process.env.BI_DEV_AUTH_BYPASS === '1') {
    throw new Error(
      'Refusing to boot: NODE_ENV=production with BI_DEV_AUTH_BYPASS=1. ' +
        'The dev-mode auth bypass is not allowed in production. ' +
        'Unset BI_DEV_AUTH_BYPASS or change NODE_ENV.',
    );
  }
}

async function main() {
  assertSafeBootMode();

  const logLevel = process.env.LOG_LEVEL ?? 'info';
  const isDev = process.env.NODE_ENV === 'development';

  const supabaseUrl = process.env.SUPABASE_URL;
  if (!supabaseUrl) throw new Error('SUPABASE_URL is required');

  const userDbUrl = process.env.SUPABASE_USER_MODE_DB_URL;
  const serviceDbUrl = process.env.SUPABASE_SERVICE_MODE_DB_URL;
  if (!userDbUrl) throw new Error('SUPABASE_USER_MODE_DB_URL is required');
  if (!serviceDbUrl) throw new Error('SUPABASE_SERVICE_MODE_DB_URL is required');

  const userDb = getUserModeDb({ databaseUrl: userDbUrl });
  const serviceDb = getServiceModeDb({ databaseUrl: serviceDbUrl });

  const jwtSecret = process.env.SUPABASE_JWT_SECRET;
  const jwtVerifier = createJwtVerifier(jwtSecret ? { supabaseUrl, jwtSecret } : { supabaseUrl });

  // Which fiscalization runs is said in the environment, and a value
  // that is missing in production or unknown anywhere stops the boot.
  const clock = () => new Date();
  const fiscalMode = fiscalizationModeFromEnv({
    nodeEnv: process.env.NODE_ENV,
    mode: process.env[FISCALIZATION_MODE_ENV],
  });

  const guestRegistrationMode = guestRegistrationModeFromEnv({
    nodeEnv: process.env.NODE_ENV,
    mode: process.env[GUEST_REGISTRATION_MODE_ENV],
  });

  const app = await buildApp({
    serviceDb,
    userDb,
    jwtVerifier,
    clock,
    fiscalization: createFiscalization(fiscalMode, { clock }),
    guestRegistration: createGuestRegistration(guestRegistrationMode, { clock }),
    fastify: {
      logger: isDev
        ? { level: logLevel, transport: { target: 'pino-pretty' } }
        : { level: logLevel },
    },
  });

  // Importing ./modules.js already validated the registry; an inconsistent
  // set of modules throws before this point and the process never listens.
  app.log.info({ modules: moduleRegistry.ordered.map((m) => m.key) }, 'modules registered');
  app.log.info('user-mode DB connected');
  app.log.info('service-mode DB connected');
  app.log.info(jwtSecret ? 'JWT verifier configured (HS256)' : 'JWT verifier configured (JWKS)');
  if (fiscalMode === 'simulated') {
    app.log.warn(
      { fiscalMode },
      'Fiscalization is SIMULATED: no receipt is sent to the tax authority',
    );
  }

  if (guestRegistrationMode === 'simulated') {
    app.log.warn(
      { guestRegistrationMode },
      'Guest registration is SIMULATED: no guest is reported to eVisitor',
    );
  }

  const port = Number(process.env.PORT ?? 3000);
  await app.listen({ port, host: '0.0.0.0' });
  app.log.info(`API listening on :${port}`);
}

main().catch((err) => {
  console.error('Fatal error during startup:', err);
  process.exit(1);
});
