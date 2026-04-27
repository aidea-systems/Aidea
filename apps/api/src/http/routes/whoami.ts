import { getCurrentTenantContext } from '@bi/core';
import type { FastifyPluginAsync } from 'fastify';

/**
 * Smoke endpoint. Reads the active TenantContext set by the auth plugin and
 * returns it as JSON. Useful for manual verification and the integration
 * test suite. Must be registered AFTER the auth plugin.
 */
export const whoamiRoutes: FastifyPluginAsync = async (app) => {
  app.get('/whoami', async () => {
    const ctx = getCurrentTenantContext();
    return { tenantId: ctx.tenantId, userId: ctx.userId, roles: ctx.roles };
  });
};
