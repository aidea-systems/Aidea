import Fastify from 'fastify';

/**
 * API bootstrap.
 *
 * Deliberately minimal for now. As we build out the module system, this
 * file becomes the composition root: loads config, initializes Supabase,
 * registers modules, wires the event bus, mounts HTTP routes.
 *
 * Don't add logic directly here - extract into modules or dedicated
 * bootstrap helpers as soon as it grows.
 */

async function main() {
  const logLevel = process.env.LOG_LEVEL ?? 'info';
  const isDev = process.env.NODE_ENV === 'development';

  const app = Fastify({
    logger: isDev ? { level: logLevel, transport: { target: 'pino-pretty' } } : { level: logLevel },
  });

  app.get('/health', async () => ({ status: 'ok' }));

  const port = Number(process.env.PORT ?? 3000);
  await app.listen({ port, host: '0.0.0.0' });
  app.log.info(`API listening on :${port}`);
}

main().catch((err) => {
  console.error('Fatal error during startup:', err);
  process.exit(1);
});
