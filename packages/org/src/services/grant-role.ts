import {
  type AccessGrantId,
  type BusinessUnitId,
  type LegalEntityId,
  type Result,
  err,
  getCurrentTenantContext,
  isValidUuid,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import type { LegalEntityLookup } from '@bi/financial-api';
import {
  type AccessGrant,
  type AccessRoles,
  type GrantPlace,
  isRoleId,
  isSamePlace,
} from '../domain/access-grant.js';
import {
  insertAccessGrant,
  listStandingGrantsOfUser,
  lockAccessGrants,
} from '../infrastructure/repositories/access-grant-repository.js';
import { findBusinessUnitById } from '../infrastructure/repositories/business-unit-repository.js';

/**
 * What handing out and taking back a role need from the composition
 * root: the list of roles (which `org` does not know, ADR 0026) and the
 * financial module's lookup, to check that a company exists.
 */
export type AccessGrantDeps = {
  roles: AccessRoles;
  legalEntities: LegalEntityLookup;
};

export type GrantRoleInput = {
  /** The sign-in account, an id of Supabase Auth. */
  userId: string;
  roleId: string;
  place: GrantPlace;
};

/**
 * `PlaceNotFound` also covers a company or venue of another tenant: the
 * lookup runs under RLS, and the two cases must not be told apart.
 */
export type GrantRoleError =
  | { kind: 'UnknownRole'; roleId: string }
  | { kind: 'PlaceNotFound'; place: GrantPlace }
  | { kind: 'PlaceInactive'; place: GrantPlace }
  | { kind: 'OutletHasNoOutlets'; businessUnitId: BusinessUnitId }
  | { kind: 'RoleAlreadyHeldWithOtherReach'; grantId: AccessGrantId };

/**
 * Hand a role out: this user holds this role at this place from now on.
 * See "AccessGrant" in docs/modules/org.md.
 *
 * Safe to repeat: a grant the user already holds for the role at the
 * place is returned as it is. One thing is not silently accepted: the
 * same role at the same venue with the other answer to "and its
 * outlets?". The caller takes the old grant back and hands out the new
 * one, so that each stands in the history with its own who and when.
 *
 * It does not check that the user exists or may enter the tenant. That
 * is the access row's to say (`app.user_tenant_access`, ADR 0010).
 *
 * A `userId` that is not a UUID is a programming error and throws: it
 * comes from the sign-in service or from a parsed request, never from
 * a person.
 */
export async function grantRole(
  db: Database,
  deps: AccessGrantDeps,
  input: GrantRoleInput,
): Promise<Result<AccessGrant, GrantRoleError>> {
  if (!isValidUuid(input.userId)) {
    throw new Error('grantRole: userId is not a UUID');
  }
  if (!isRoleId(input.roleId) || !deps.roles.has(input.roleId)) {
    return err({ kind: 'UnknownRole', roleId: input.roleId });
  }

  const ctx = getCurrentTenantContext();
  return withTenantTx(db, async (tx) => {
    const { place } = input;
    if (place.kind === 'company') {
      const problem = await companyProblem(deps, tx, place.legalEntityId);
      if (problem !== null) return err({ kind: problem, place });
    }
    if (place.kind === 'unit') {
      const unit = await findBusinessUnitById(tx, place.businessUnitId);
      if (unit === null) return err({ kind: 'PlaceNotFound', place });
      if (!unit.isActive) return err({ kind: 'PlaceInactive', place });
      if (place.withOutlets && unit.parentUnitId !== null) {
        return err({ kind: 'OutletHasNoOutlets', businessUnitId: unit.id });
      }
    }

    await lockAccessGrants(tx, ctx.tenantId);

    const held = (await listStandingGrantsOfUser(tx, input.userId)).find(
      (grant) => grant.roleId === input.roleId && isSamePlace(grant.place, place),
    );
    if (held !== undefined) {
      if (reachOf(held.place) !== reachOf(place)) {
        return err({ kind: 'RoleAlreadyHeldWithOtherReach', grantId: held.id });
      }
      return ok(held);
    }

    return ok(
      await insertAccessGrant(tx, {
        tenantId: ctx.tenantId,
        userId: input.userId,
        roleId: input.roleId,
        place,
        grantedBy: ctx.userId,
      }),
    );
  });
}

async function companyProblem(
  deps: AccessGrantDeps,
  tx: TenantTx,
  legalEntityId: LegalEntityId,
): Promise<'PlaceNotFound' | 'PlaceInactive' | null> {
  const legalEntity = await deps.legalEntities.findLegalEntity(tx, legalEntityId);
  if (legalEntity === null) return 'PlaceNotFound';
  if (!legalEntity.isActive) return 'PlaceInactive';
  return null;
}

/** Whether a grant reaches outlets. Only a grant at a venue has the choice. */
function reachOf(place: GrantPlace): boolean {
  return place.kind === 'unit' && place.withOutlets;
}
