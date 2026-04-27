import { type TenantContext, enterTenantContext } from '@bi/core';
import { type Database, userTenantAccess } from '@bi/financial';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import fp from 'fastify-plugin';
import type { JwtVerifier } from '../auth/verify-jwt.js';

/**
 * Auth plugin.
 *
 * Registers an onRequest hook scoped to the encapsulation context where
 * THIS plugin is registered (not a child scope of its own — see fastify-plugin
 * below). The hook:
 *   1. Honours the dev-mode bypass when both gates are set (NODE_ENV !== 'production'
 *      AND BI_DEV_AUTH_BYPASS=1). Synthesises a TenantContext from BI_DEV_TENANT_ID
 *      and BI_DEV_USER_ID and skips JWT verification.
 *   2. Otherwise extracts the JWT from `Authorization: Bearer <token>`,
 *      verifies it, looks up the user's active access rows in
 *      `app.user_tenant_access` via the service-mode connection (cross-tenant
 *      by design — no tenant context exists yet), resolves the tenant, and
 *      enters the AsyncLocalStorage frame via `enterTenantContext`.
 *
 * The plugin is wrapped with `fastify-plugin` so its addHook bypasses Fastify's
 * default per-plugin encapsulation and applies to the PARENT scope where the
 * plugin was registered. The composition root registers this plugin INSIDE an
 * inner encapsulation scope so the hook applies only to that scope's siblings
 * (the protected routes). Public routes (e.g. /health) live as siblings of
 * that inner scope at the outer app level; the hook never fires for them.
 *
 * One mechanism: `getCurrentTenantContext()` reads from AsyncLocalStorage and
 * nothing else. There is no `req.tenantContext` parallel reader.
 */

export interface AuthPluginOptions {
  serviceDb: Database;
  jwtVerifier: JwtVerifier;
}

const ERROR_BODY_UNAUTHORIZED = { error: 'unauthorized' } as const;
const ERROR_BODY_FORBIDDEN = { error: 'forbidden' } as const;

const authPluginInner: FastifyPluginAsync<AuthPluginOptions> = async (app, opts) => {
  const { serviceDb, jwtVerifier } = opts;

  app.addHook('onRequest', async (request, reply) => {
    if (process.env.NODE_ENV !== 'production' && process.env.BI_DEV_AUTH_BYPASS === '1') {
      const tenantId = process.env.BI_DEV_TENANT_ID;
      const userId = process.env.BI_DEV_USER_ID;
      if (!tenantId || !userId) {
        request.log.error('BI_DEV_AUTH_BYPASS=1 but BI_DEV_TENANT_ID/BI_DEV_USER_ID is unset');
        return reply.code(500).send({ error: 'server_misconfigured' });
      }
      enterTenantContext({ tenantId, userId, roles: [] });
      return;
    }

    const header = request.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return reply.code(401).send(ERROR_BODY_UNAUTHORIZED);
    }
    const token = header.slice('Bearer '.length).trim();
    if (!token) {
      return reply.code(401).send(ERROR_BODY_UNAUTHORIZED);
    }

    const verified = await jwtVerifier(token);
    if (!verified.ok) {
      return reply.code(401).send(ERROR_BODY_UNAUTHORIZED);
    }
    const userId = verified.value.sub;

    // Cross-tenant lookup. service-mode bypasses RLS; no withExplicitTenant
    // here because no tenant context exists yet (we're discovering it).
    const rows = await serviceDb
      .select({
        tenantId: userTenantAccess.tenantId,
        roles: userTenantAccess.roles,
      })
      .from(userTenantAccess)
      .where(and(eq(userTenantAccess.userId, userId), eq(userTenantAccess.isActive, true)));

    if (rows.length === 0) {
      return reply.code(403).send(ERROR_BODY_FORBIDDEN);
    }

    let resolved: { tenantId: string; roles: readonly string[] };
    if (rows.length === 1) {
      const only = rows[0];
      if (!only) {
        return reply.code(403).send(ERROR_BODY_FORBIDDEN);
      }
      resolved = { tenantId: only.tenantId, roles: only.roles };
    } else {
      const headerTenantId = request.headers['x-tenant-id'];
      const requestedTenantId = typeof headerTenantId === 'string' ? headerTenantId : undefined;
      if (!requestedTenantId) {
        return reply.code(400).send({
          error: 'tenant_required',
          available_tenant_ids: rows.map((r) => r.tenantId),
        });
      }
      const match = rows.find((r) => r.tenantId === requestedTenantId);
      if (!match) {
        // Don't leak whether the tenant exists.
        return reply.code(403).send(ERROR_BODY_FORBIDDEN);
      }
      resolved = { tenantId: match.tenantId, roles: match.roles };
    }

    const ctx: TenantContext = {
      tenantId: resolved.tenantId,
      userId,
      roles: resolved.roles,
    };
    enterTenantContext(ctx);
  });
};

export const authPlugin = fp<AuthPluginOptions>(authPluginInner, {
  name: 'auth',
  fastify: '5.x',
});
