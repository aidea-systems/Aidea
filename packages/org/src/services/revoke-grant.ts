import { type AccessGrantId, type Result, err, getCurrentTenantContext, ok } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { type AccessGrant, grantIsAtGroup } from '../domain/access-grant.js';
import {
  findAccessGrantById,
  listStandingGrantsAtGroup,
  lockAccessGrants,
  revokeAccessGrantRow,
} from '../infrastructure/repositories/access-grant-repository.js';
import type { AccessGrantDeps } from './grant-role.js';

export type RevokeGrantError =
  | { kind: 'GrantNotFound'; id: AccessGrantId }
  | { kind: 'LastAccessManager'; id: AccessGrantId };

/**
 * Take a role back. See "AccessGrant" in docs/modules/org.md.
 *
 * The row is marked with who and when and is never deleted. A grant
 * that was already taken back is returned as it is, so the call is safe
 * to repeat.
 *
 * One grant cannot be taken back: the last one at the group whose role
 * may manage access (`LastAccessManager`). Without it an organisation
 * could leave itself with nobody able to hand out a role (ADR 0026,
 * decision 7). The rule is checked under the tenant's lock, so two
 * calls that each take back one of the last two cannot both pass.
 *
 * Only `deps.roles` is used; the type is the one `grantRole` takes so
 * that a caller builds the dependencies once.
 */
export async function revokeGrant(
  db: Database,
  deps: Pick<AccessGrantDeps, 'roles'>,
  input: { id: AccessGrantId },
): Promise<Result<AccessGrant, RevokeGrantError>> {
  const ctx = getCurrentTenantContext();
  return withTenantTx(db, async (tx) => {
    await lockAccessGrants(tx, ctx.tenantId);

    const grant = await findAccessGrantById(tx, input.id);
    if (grant === null) return err({ kind: 'GrantNotFound', id: input.id });
    if (grant.revokedAt !== null) return ok(grant);

    if (grantIsAtGroup(grant.place) && deps.roles.managesAccess(grant.roleId)) {
      const others = (await listStandingGrantsAtGroup(tx)).filter(
        (other) => other.id !== grant.id && deps.roles.managesAccess(other.roleId),
      );
      if (others.length === 0) return err({ kind: 'LastAccessManager', id: grant.id });
    }

    const revoked = await revokeAccessGrantRow(tx, grant.id, ctx.userId);
    if (revoked === null) {
      // Standing a moment ago, under a lock nobody else can hold.
      throw new Error(`revokeGrant: access grant ${grant.id} stopped standing under the lock`);
    }
    return ok(revoked);
  });
}
