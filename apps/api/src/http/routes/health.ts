import type { FastifyPluginAsync } from 'fastify';

/**
 * Liveness endpoint. Plugin order is the gating mechanism — register this
 * BEFORE the auth plugin so the auth onRequest hook never fires for it.
 */
export const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get('/health', async () => ({ status: 'ok' as const }));
};
