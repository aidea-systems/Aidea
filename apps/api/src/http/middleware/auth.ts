import { type TenantContext, runWithTenantContext } from '@bi/core';
import { type Database, userTenantAccess } from '@bi/financial';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { JwtVerifier } from '../auth/verify-jwt.js';

/**
 * Auth plugin.
 *
 * Registers an onRequest hook scoped to the encapsulation context where
 * THIS plugin is registered. The hook:
 *   1. Honours the dev-mode bypass when both gates are set (NODE_ENV !== 'production'
 *      AND BI_DEV_AUTH_BYPASS=1). Synthesises a TenantContext from BI_DEV_TENANT_ID
 *      and BI_DEV_USER_ID and skips JWT verification.
 *   2. Otherwise extracts the JWT from `Authorization: Bearer <token>`,
 *      verifies it, looks up the user's active access rows in
 *      `app.user_tenant_access` via the service-mode connection (cross-tenant
 *      by design — no tenant context exists yet), resolves the tenant, and
 *      wraps the rest of the request lifecycle in `runWithTenantContext`.
 *
 * The hook is callback-style — `(request, reply, done) => void` — and calls
 * `runWithTenantContext(ctx, () => done())` once the context is resolved.
 * Async work (JWT verify, DB lookup) happens inside an inner async function
 * whose promise is consumed before `done()` is invoked. The callback shape
 * is required: `als.enterWith` does not propagate to continuations scheduled
 * before the call (which is exactly what `await` does inside an async hook),
 * so the `als.run`-based `runWithTenantContext` is the only mechanism that
 * binds the store for the rest of the request lifecycle reliably.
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

type Resolution = { kind: 'sent' } | { kind: 'ctx'; ctx: TenantContext };

const authPluginInner: FastifyPluginAsync<AuthPluginOptions> = async (app, opts) => {
  const { serviceDb, jwtVerifier } = opts;

  async function resolveContext(request: FastifyRequest, reply: FastifyReply): Promise<Resolution> {
    if (process.env.NODE_ENV !== 'production' && process.env.BI_DEV_AUTH_BYPASS === '1') {
      const tenantId = process.env.BI_DEV_TENANT_ID;
      const userId = process.env.BI_DEV_USER_ID;
      if (!tenantId || !userId) {
        request.log.error('BI_DEV_AUTH_BYPASS=1 but BI_DEV_TENANT_ID/BI_DEV_USER_ID is unset');
        await reply.code(500).send({ error: 'server_misconfigured' });
        return { kind: 'sent' };
      }
      return { kind: 'ctx', ctx: { tenantId, userId, roles: [] } };
    }

    const header = request.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      await reply.code(401).send(ERROR_BODY_UNAUTHORIZED);
      return { kind: 'sent' };
    }
    const token = header.slice('Bearer '.length).trim();
    if (!token) {
      await reply.code(401).send(ERROR_BODY_UNAUTHORIZED);
      return { kind: 'sent' };
    }

    const verified = await jwtVerifier(token);
    if (!verified.ok) {
      await reply.code(401).send(ERROR_BODY_UNAUTHORIZED);
      return { kind: 'sent' };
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
      await reply.code(403).send(ERROR_BODY_FORBIDDEN);
      return { kind: 'sent' };
    }

    let resolved: { tenantId: string; roles: readonly string[] };
    if (rows.length === 1) {
      const only = rows[0];
      if (!only) {
        await reply.code(403).send(ERROR_BODY_FORBIDDEN);
        return { kind: 'sent' };
      }
      resolved = { tenantId: only.tenantId, roles: only.roles };
    } else {
      const headerTenantId = request.headers['x-tenant-id'];
      const requestedTenantId = typeof headerTenantId === 'string' ? headerTenantId : undefined;
      if (!requestedTenantId) {
        await reply.code(400).send({
          error: 'tenant_required',
          available_tenant_ids: rows.map((r) => r.tenantId),
        });
        return { kind: 'sent' };
      }
      const match = rows.find((r) => r.tenantId === requestedTenantId);
      if (!match) {
        // Don't leak whether the tenant exists.
        await reply.code(403).send(ERROR_BODY_FORBIDDEN);
        return { kind: 'sent' };
      }
      resolved = { tenantId: match.tenantId, roles: match.roles };
    }

    return {
      kind: 'ctx',
      ctx: { tenantId: resolved.tenantId, userId, roles: resolved.roles },
    };
  }

  app.addHook('onRequest', (request, reply, done) => {
    resolveContext(request, reply)
      .then((result) => {
        if (result.kind === 'sent') {
          // Error response was already sent; do not advance the lifecycle.
          return;
        }
        runWithTenantContext(result.ctx, () => done());
      })
      .catch((err: unknown) => {
        request.log.error({ err }, 'auth middleware unexpected failure');
        // Let Fastify's default error handler turn this into a generic 500.
        done(err instanceof Error ? err : new Error('auth middleware failure'));
      });
  });
};

export const authPlugin = fp<AuthPluginOptions>(authPluginInner, {
  name: 'auth',
  fastify: '5.x',
});
