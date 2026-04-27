import { getServiceModeDb, getUserModeDb } from '@bi/financial';
import Fastify from 'fastify';

/**
 * API bootstrap.
 *
 * Composition root: reads env, builds the two DB clients (user-mode and
 * service-mode per ADR 0010), and starts Fastify. Wiring of the clients
 * into the auth middleware and request handlers lands in Part 2.
 */

async function main() {
  const logLevel = process.env.LOG_LEVEL ?? 'info';
  const isDev = process.env.NODE_ENV === 'development';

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

  // Intentionally unused for now — Part 2 wires these into the auth
  // middleware (service-mode for the user_tenant_access lookup) and into
  // request handlers (user-mode via the withTenantTx helper).
  void userDb;
  void serviceDb;

  app.get('/health', async () => ({ status: 'ok' }));

  const port = Number(process.env.PORT ?? 3000);
  await app.listen({ port, host: '0.0.0.0' });
  app.log.info(`API listening on :${port}`);
}

main().catch((err) => {
  console.error('Fatal error during startup:', err);
  process.exit(1);
});
