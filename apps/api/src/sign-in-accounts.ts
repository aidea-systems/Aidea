import { SYSTEM_ACTOR_ID, isOk, runWithTenantContext } from '@bi/core';
import { type Database, userTenantAccess } from '@bi/db';
import { legalEntityLookup } from '@bi/financial';
import {
  type AccessGrant,
  type GrantPlace,
  type GrantRoleError,
  ensureUserProfile,
  grantRole,
} from '@bi/org';
import { createClient } from '@supabase/supabase-js';
import { type RoleId, accessRoles } from './access.js';

/**
 * What the two command-line tools that add people share: the seed
 * (`seed-organization.ts`) and `add-user.ts`. Until a person can be
 * invited from the app (ADR 0026, decision 10), these are how a sign-in
 * account comes to exist, may enter a tenant, and holds a role.
 *
 * For command-line tools only. The Supabase service key these functions
 * take never belongs in the API process, and nothing here is imported
 * by it.
 */

export type SignInService = {
  supabaseUrl: string;
  /** Never logged, never returned, never given to anything a browser loads. */
  serviceRoleKey: string;
};

export type EnsuredSignInUser = { userId: string; created: boolean };

/**
 * The id of the sign-in account with this email, created with the given
 * password if there is none.
 *
 * An account that exists keeps its password unless `resetPassword` is
 * set. Only the local seed sets it, so that the password in `.env` is
 * the one that works; a tool run against a real environment must never
 * overwrite a person's password.
 *
 * `password` may be left out when the account is expected to exist; if
 * it then does not, this throws.
 */
export async function ensureSignInUser(
  service: SignInService,
  email: string,
  password: string | undefined,
  options: { resetPassword: boolean },
): Promise<EnsuredSignInUser> {
  // Server-side admin client. The key stays in this process.
  const admin = createClient(service.supabaseUrl, service.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Paged, so that an environment with many users is searched whole.
  const perPage = 1000;
  let existing: { id: string } | undefined;
  for (let page = 1; existing === undefined; page += 1) {
    const listed = await admin.auth.admin.listUsers({ page, perPage });
    if (listed.error) throw new Error(`Listing users failed: ${listed.error.message}`);
    existing = listed.data.users.find((user) => user.email === email);
    if (listed.data.users.length < perPage) break;
  }

  if (existing !== undefined) {
    if (options.resetPassword) {
      if (password === undefined) throw new Error('resetPassword needs a password');
      const updated = await admin.auth.admin.updateUserById(existing.id, { password });
      if (updated.error) throw new Error(`Updating the user failed: ${updated.error.message}`);
    }
    return { userId: existing.id, created: false };
  }

  if (password === undefined) {
    throw new Error('There is no such sign-in account, and no password was given to create it.');
  }
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) throw new Error(`Creating the user failed: ${created.error.message}`);
  return { userId: created.data.user.id, created: true };
}

/**
 * Let a user enter a tenant (`app.user_tenant_access`, ADR 0010).
 * Control plane: service mode, with both ids given explicitly. This
 * opens the door and nothing behind it; what the user may do is their
 * grants (ADR 0026).
 */
export async function allowIntoTenant(
  serviceDb: Database,
  userId: string,
  tenantId: string,
): Promise<void> {
  await serviceDb
    .insert(userTenantAccess)
    .values({ userId, tenantId, roles: [], isActive: true })
    .onConflictDoUpdate({
      target: [userTenantAccess.userId, userTenantAccess.tenantId],
      set: { isActive: true },
    });
}

/**
 * Make sure the user has a profile in the tenant, with the name and the
 * address given where the profile has none (`app.user_profiles`, ADR
 * 0026, decision 11). A role can be handed only to a user with one, and
 * it is what the Users screen lists. Never overwrites what is there.
 */
export async function describeUser(
  userDb: Database,
  tenantId: string,
  userId: string,
  known: { displayName?: string; email?: string },
): Promise<void> {
  await runWithTenantContext({ tenantId, userId: SYSTEM_ACTOR_ID, roles: [] }, () =>
    ensureUserProfile(userDb, { userId, ...known }),
  );
}

/**
 * Hand a role out as the system actor, through the same service a
 * request will use. Safe to repeat: a grant already held is returned.
 */
export async function giveRole(
  userDb: Database,
  tenantId: string,
  userId: string,
  roleId: RoleId,
  place: GrantPlace,
): Promise<AccessGrant> {
  const result = await runWithTenantContext({ tenantId, userId: SYSTEM_ACTOR_ID, roles: [] }, () =>
    grantRole(
      userDb,
      { roles: accessRoles, legalEntities: legalEntityLookup },
      { userId, roleId, place },
    ),
  );
  if (!isOk(result)) {
    throw new Error(`Handing out "${roleId}" failed: ${describe(result.error)}`);
  }
  return result.value;
}

function describe(error: GrantRoleError): string {
  switch (error.kind) {
    case 'UnknownRole':
      return `there is no role "${error.roleId}"`;
    case 'PlaceNotFound':
      return 'no such company or venue in this tenant';
    case 'PlaceInactive':
      return 'that company or venue is closed';
    case 'OutletHasNoOutlets':
      return 'an outlet has no outlets of its own';
    case 'RoleAlreadyHeldWithOtherReach':
      return `the user already holds the role there with the other answer to "and its outlets" (grant ${error.grantId})`;
  }
}
