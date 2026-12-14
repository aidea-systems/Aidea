import { getCurrentTenantContext } from '@bi/core';
import type { GrantPlace } from '@bi/org';
import type { FastifyPluginAsync } from 'fastify';
import { callerAccess } from '../lib/access-guard.js';

/**
 * `GET /v1/me` - who the caller is and what they hold (ADR 0026).
 *
 *   { userId, tenantId, grants: [{ id, roleId, at, withOutlets }] }
 *
 * `at` is the id of the place as `GET /v1/organization` names it: the
 * group's id (the tenant's), a company's, or a venue's. The web app
 * builds its access rules from this answer; a role id it does not know
 * opens nothing there.
 *
 * Asks nothing but a valid sign-in, so that a user who holds no role
 * can still be told so. The grants are the ones the access check read
 * for this very request. Under the development bypass the caller holds
 * no grant and is treated as an owner; the one entry then has `id: null`.
 */
export const meRoutes: FastifyPluginAsync = async (app) => {
  app.get('/v1/me', async (request) => {
    const { tenantId, userId } = getCurrentTenantContext();
    return {
      userId,
      tenantId,
      grants: callerAccess(request).grants.map((grant) => ({
        id: grant.id,
        roleId: grant.roleId,
        at: placeId(grant.place, tenantId),
        withOutlets: grant.place.kind === 'unit' && grant.place.withOutlets,
      })),
    };
  });
};

function placeId(place: GrantPlace, tenantId: string): string {
  switch (place.kind) {
    case 'group':
      return tenantId;
    case 'company':
      return place.legalEntityId;
    case 'unit':
      return place.businessUnitId;
  }
}
