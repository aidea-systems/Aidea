import { getCurrentTenantContext, isOk } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type AccessGrant,
  type AccessGrantDeps,
  type GrantPlace,
  type UserWithGrants,
  grantRoleToUser,
  listUserNames,
  listUsers,
  revokeGrant,
  updateUserProfile,
} from '@bi/org';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import {
  type UserBodyError,
  parseAccessGrantIdPathParam,
  parseGrantBody,
  parseUpdateUserBody,
  parseUserIdPathParam,
} from '../../validation/org/users.js';

/**
 * The users of an organisation and the roles they hold (org module; ADR
 * 0026, second stage; docs/modules/org.md "UserProfile", "AccessGrant").
 *
 * For an owner (`access.manage`, asked at the group):
 *   GET   /v1/users                       every user with what they hold,
 *                                         and the roles that can be handed out
 *   PATCH /v1/users/:userId               name, staff member; null clears
 *   POST  /v1/users/:userId/grants        hand a role out at a place
 *   POST  /v1/access-grants/:id/revoke    take a grant back
 *
 * For the roles whose screens say who did something (`users.names`):
 *   GET   /v1/user-names                  each user's id and name, nothing else
 *
 * A user's address is in the answer of `GET /v1/users` and nowhere
 * else. It is personal data: never log it.
 *
 * Handing a role out answers 200 with the grant whether it is new or
 * was already held: either way the user holds it now.
 *
 * Status codes:
 *   400 - malformed id or body; `unknown_role`
 *   404 - `user_not_found` (also a user of another organisation),
 *         `place_not_found`, `staff_member_not_found`, `grant_not_found`
 *   409 - a closed place, "with outlets" at an outlet, the same role at
 *         the place with the other reach, a staff member who is already
 *         another user, the last grant that manages access
 */
export interface UsersRoutesOptions {
  userDb: Database;
  /** The list of roles and the legal-entity lookup, as `grantRole` takes them. */
  deps: AccessGrantDeps;
  /** The ids of the roles that can be handed out, in the order to offer them. */
  roleIds: readonly string[];
}

export const usersRoutes: FastifyPluginAsync<UsersRoutesOptions> = async (app, opts) => {
  app.get('/v1/users', async (_request, reply) => {
    const { tenantId } = getCurrentTenantContext();
    const users = await withTenantTx(opts.userDb, (tx) => listUsers(tx));
    return reply.code(200).send({
      roles: opts.roleIds,
      users: users.map((user) => serializeUser(user, tenantId)),
    });
  });

  app.get('/v1/user-names', async (_request, reply) => {
    const users = await withTenantTx(opts.userDb, (tx) => listUserNames(tx));
    return reply.code(200).send({ users });
  });

  app.patch('/v1/users/:userId', async (request, reply) => {
    const path = parseUserIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_user_id') {
      return reply.code(400).send({ error: 'invalid_user_id' });
    }
    const body = parseUpdateUserBody(request.body);
    if (!isOk(body)) return replyWithBodyError(reply, body.error);

    const result = await updateUserProfile(opts.userDb, path.userId, body.value);
    if (!isOk(result)) {
      const e = result.error;
      switch (e.kind) {
        case 'UserNotFound':
          return reply.code(404).send({ error: 'user_not_found' });
        case 'InvalidUserName':
          return reply.code(400).send({ error: 'invalid_user_name', maxLength: e.maxLength });
        case 'StaffMemberNotFound':
          return reply.code(404).send({ error: 'staff_member_not_found', ...e });
        case 'StaffMemberAlreadyLinked':
          return reply.code(409).send({ error: e.kind, ...e });
      }
    }
    // The list is what a client shows; it is read again after a change.
    const { tenantId } = getCurrentTenantContext();
    const users = await withTenantTx(opts.userDb, (tx) => listUsers(tx));
    const user = users.find((entry) => entry.profile.userId === path.userId);
    if (user === undefined) {
      throw new Error('PATCH /v1/users/:userId: the user is not in the list after the update');
    }
    return reply.code(200).send(serializeUser(user, tenantId));
  });

  app.post('/v1/users/:userId/grants', async (request, reply) => {
    const path = parseUserIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_user_id') {
      return reply.code(400).send({ error: 'invalid_user_id' });
    }
    const body = parseGrantBody(request.body);
    if (!isOk(body)) return replyWithBodyError(reply, body.error);

    const result = await grantRoleToUser(opts.userDb, opts.deps, {
      userId: path.userId,
      roleId: body.value.roleId,
      place: body.value.place,
    });
    if (!isOk(result)) {
      const e = result.error;
      switch (e.kind) {
        case 'UserNotFound':
          return reply.code(404).send({ error: 'user_not_found' });
        case 'UnknownRole':
          return reply.code(400).send({ error: 'unknown_role', roleId: e.roleId });
        case 'PlaceNotFound':
          return reply.code(404).send({ error: 'place_not_found' });
        case 'PlaceInactive':
          return reply.code(409).send({ error: e.kind });
        case 'OutletHasNoOutlets':
          return reply.code(409).send({ error: e.kind, ...e });
        case 'RoleAlreadyHeldWithOtherReach':
          return reply.code(409).send({ error: e.kind, ...e });
      }
    }
    const { tenantId } = getCurrentTenantContext();
    return reply.code(200).send(serializeGrant(result.value, tenantId));
  });

  app.post('/v1/access-grants/:id/revoke', async (request, reply) => {
    const path = parseAccessGrantIdPathParam(request.params);
    if (path.kind === 'invalid_path_param') {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    if (path.kind === 'invalid_access_grant_id') {
      return reply.code(400).send({ error: 'invalid_access_grant_id', details: path.details });
    }
    const result = await revokeGrant(opts.userDb, opts.deps, { id: path.id });
    if (!isOk(result)) {
      const e = result.error;
      switch (e.kind) {
        case 'GrantNotFound':
          return reply.code(404).send({ error: 'grant_not_found' });
        case 'LastAccessManager':
          return reply.code(409).send({ error: e.kind });
      }
    }
    const { tenantId } = getCurrentTenantContext();
    return reply.code(200).send(serializeGrant(result.value, tenantId));
  });
};

function replyWithBodyError(reply: FastifyReply, e: UserBodyError): FastifyReply {
  switch (e.kind) {
    case 'InvalidBody':
      return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
    case 'InvalidStaffMemberId':
      return reply.code(400).send({ error: 'invalid_staff_member_id', details: e.details });
    case 'InvalidLegalEntityId':
      return reply.code(400).send({ error: 'invalid_legal_entity_id', details: e.details });
    case 'InvalidBusinessUnitId':
      return reply.code(400).send({ error: 'invalid_business_unit_id', details: e.details });
  }
}

/** The id of a place as `GET /v1/organization` names it: the group's is the tenant's. */
export function placeId(place: GrantPlace, tenantId: string): string {
  switch (place.kind) {
    case 'group':
      return tenantId;
    case 'company':
      return place.legalEntityId;
    case 'unit':
      return place.businessUnitId;
  }
}

function serializeGrant(grant: AccessGrant, tenantId: string): Record<string, unknown> {
  return {
    id: grant.id,
    userId: grant.userId,
    roleId: grant.roleId,
    at: placeId(grant.place, tenantId),
    withOutlets: grant.place.kind === 'unit' && grant.place.withOutlets,
    grantedAt: grant.grantedAt.toISOString(),
    revokedAt: grant.revokedAt === null ? null : grant.revokedAt.toISOString(),
  };
}

function serializeUser(user: UserWithGrants, tenantId: string): Record<string, unknown> {
  return {
    userId: user.profile.userId,
    name: user.profile.displayName,
    email: user.profile.email,
    staffMember: user.staffMember,
    grants: user.grants.map((grant) => serializeGrant(grant, tenantId)),
  };
}
