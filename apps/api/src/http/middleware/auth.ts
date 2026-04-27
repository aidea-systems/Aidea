import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * Authentication middleware.
 *
 * Responsibilities:
 *  1. Extract the JWT from the Authorization header.
 *  2. Verify it against Supabase's JWKS (or locally-cached keys).
 *  3. Load the user's tenant and role from our own `user_tenant_access` table.
 *  4. Attach a TenantContext to the request for downstream handlers.
 *
 * This file is a scaffold. The actual JWT verification + tenant lookup is
 * implemented in a dedicated Claude Code session. The shape of the function
 * is fixed here so other code can depend on it.
 */

export interface AuthenticatedRequest extends FastifyRequest {
  tenantContext?: {
    tenantId: string;
    userId: string;
    legalEntityId?: string;
    roles: string[];
    jwt: string;
  };
}

export async function authMiddleware(
  request: AuthenticatedRequest,
  reply: FastifyReply,
): Promise<void> {
  // TODO(auth-session): implement JWT verification via Supabase JWKS
  // TODO(auth-session): implement tenant lookup from user_tenant_access table
  // TODO(auth-session): attach tenantContext to the request

  const authHeader = request.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return reply.code(401).send({ error: 'Missing or malformed Authorization header' });
  }

  // For local development only - bypass auth when DEV_TENANT_ID is set.
  // Remove this branch before any non-dev deploy.
  if (process.env.NODE_ENV === 'development' && process.env.DEV_TENANT_ID) {
    const ctx: AuthenticatedRequest['tenantContext'] = {
      tenantId: process.env.DEV_TENANT_ID,
      userId: process.env.DEV_USER_ID ?? '',
      roles: ['owner'],
      jwt: authHeader.slice(7),
    };
    if (process.env.DEV_LEGAL_ENTITY_ID) {
      ctx.legalEntityId = process.env.DEV_LEGAL_ENTITY_ID;
    }
    request.tenantContext = ctx;
    return;
  }

  return reply.code(501).send({ error: 'Auth not yet implemented' });
}
