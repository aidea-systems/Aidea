import { getCurrentTenantContext } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { findUserWithStaffMember } from '@bi/org';
import type { FastifyPluginAsync } from 'fastify';
import { callerAccess } from '../lib/access-guard.js';
import { placeId } from './org/users.js';

/**
 * `GET /v1/me` - who the caller is and what they hold (ADR 0026).
 *
 *   { userId, tenantId, name, staffMember, grants: [{ id, roleId, at, withOutlets }] }
 *
 * `name` and `staffMember` (`{ id, name }`) come from the caller's
 * profile and are each null when it has none. `at` is the id of the
 * place as `GET /v1/organization` names it: the group's id (the
 * tenant's), a company's, or a venue's. The web app builds its access
 * rules from this answer; a role id it does not know opens nothing
 * there.
 *
 * Asks nothing but a valid sign-in, so that a user who holds no role
 * can still be told so. The grants are the ones the access check read
 * for this very request. Under the development bypass the caller holds
 * no grant and is treated as an owner; the one entry then has `id: null`.
 */
export interface MeRoutesOptions {
  userDb: Database;
}

export const meRoutes: FastifyPluginAsync<MeRoutesOptions> = async (app, opts) => {
  app.get('/v1/me', async (request) => {
    const { tenantId, userId } = getCurrentTenantContext();
    const mine = await withTenantTx(opts.userDb, (tx) => findUserWithStaffMember(tx, userId));
    return {
      userId,
      tenantId,
      name: mine?.profile.displayName ?? null,
      staffMember: mine?.staffMember ?? null,
      grants: callerAccess(request).grants.map((grant) => ({
        id: grant.id,
        roleId: grant.roleId,
        at: placeId(grant.place, tenantId),
        withOutlets: grant.place.kind === 'unit' && grant.place.withOutlets,
      })),
    };
  });
};
