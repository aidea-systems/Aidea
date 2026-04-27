import { getServiceModeDb, getUserModeDb } from '@bi/financial';
import Fastify from 'fastify';
import { createJwtVerifier } from './http/auth/verify-jwt.js';
import { authPlugin } from './http/middleware/auth.js';
import { healthRoutes } from './http/routes/health.js';
import { whoamiRoutes } from './http/routes/whoami.js';

/**
 * API bootstrap.
 *
 * Composition root: reads env, builds the JWT verifier and the two DB
 * clients (user-mode and service-mode per ADR 0010), and wires Fastify with
 * unauthenticated routes first, then the auth plugin, then the authenticated
 * routes.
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

  const app = Fastify({
    logger: isDev ? { level: logLevel, transport: { target: 'pino-pretty' } } : { level: logLevel },
  });

  const userDb = getUserModeDb({ databaseUrl: userDbUrl });
  const serviceDb = getServiceModeDb({ databaseUrl: serviceDbUrl });
  app.log.info('user-mode DB connected');
  app.log.info('service-mode DB connected');

  const jwtSecret = process.env.SUPABASE_JWT_SECRET;
  const jwtVerifier = createJwtVerifier(jwtSecret ? { supabaseUrl, jwtSecret } : { supabaseUrl });
  app.log.info(jwtSecret ? 'JWT verifier configured (HS256)' : 'JWT verifier configured (JWKS)');

  // Encapsulation is the gating mechanism for unauthenticated routes.
  // Public routes (healthRoutes) register at the outer scope; everything
  // that requires auth registers inside an inner encapsulation context that
  // also hosts the auth plugin, so the onRequest hook is scoped to that
  // context only. Adding a new authenticated route module = register it
  // inside the inner scope.
  await app.register(healthRoutes);
  await app.register(async (protectedScope) => {
    await protectedScope.register(authPlugin, { serviceDb, jwtVerifier });
    await protectedScope.register(whoamiRoutes);
  });

  // userDb is wired here so request handlers can reach for it via the
  // composition root once route modules accept it. Not consumed yet — domain
  // entities and their query services land in subsequent sessions.
  void userDb;

  const port = Number(process.env.PORT ?? 3000);
  await app.listen({ port, host: '0.0.0.0' });
  app.log.info(`API listening on :${port}`);
}

main().catch((err) => {
  console.error('Fatal error during startup:', err);
  process.exit(1);
});
