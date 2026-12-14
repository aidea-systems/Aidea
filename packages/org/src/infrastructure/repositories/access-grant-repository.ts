import type { AccessGrantId, BusinessUnitId, LegalEntityId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { type AccessGrant, type GrantPlace, rowToAccessGrant } from '../../domain/access-grant.js';
import { accessGrants } from '../db/tables/access-grants.js';

/**
 * The lock every change to a tenant's grants takes first: an advisory
 * lock per tenant, held until the transaction ends. It makes handing
 * out and taking back run one after the other, which is what lets
 * "is this the last one who manages access?" be answered and acted on
 * without another change slipping in between.
 *
 * The key is prefixed, so it cannot collide with another module's
 * advisory locks.
 */
export async function lockAccessGrants(tx: TenantTx, tenantId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended('org.access_grants:' || ${tenantId}::uuid::text, 0))`,
  );
}

export type AccessGrantInsertData = {
  tenantId: string;
  userId: string;
  roleId: string;
  place: GrantPlace;
  grantedBy: string;
};

function placeColumns(place: GrantPlace): {
  placeKind: string;
  legalEntityId: LegalEntityId | null;
  businessUnitId: BusinessUnitId | null;
  withOutlets: boolean;
} {
  switch (place.kind) {
    case 'group':
      return { placeKind: 'group', legalEntityId: null, businessUnitId: null, withOutlets: false };
    case 'company':
      return {
        placeKind: 'company',
        legalEntityId: place.legalEntityId,
        businessUnitId: null,
        withOutlets: false,
      };
    case 'unit':
      return {
        placeKind: 'unit',
        legalEntityId: null,
        businessUnitId: place.businessUnitId,
        withOutlets: place.withOutlets,
      };
  }
}

export async function insertAccessGrant(
  tx: TenantTx,
  data: AccessGrantInsertData,
): Promise<AccessGrant> {
  const inserted = await tx
    .insert(accessGrants)
    .values({
      tenantId: data.tenantId,
      userId: data.userId,
      roleId: data.roleId,
      grantedBy: data.grantedBy,
      ...placeColumns(data.place),
    })
    .returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertAccessGrant: returning() yielded no row');
  }
  return rowToAccessGrant(row);
}

/** One grant by id, standing or taken back. */
export async function findAccessGrantById(
  tx: TenantTx,
  id: AccessGrantId,
): Promise<AccessGrant | null> {
  const rows = await tx.select().from(accessGrants).where(eq(accessGrants.id, id)).limit(1);
  const row = rows[0];
  return row ? rowToAccessGrant(row) : null;
}

/**
 * The grants a user holds now, oldest first. This is what the API's
 * access check reads on every request (ADR 0026, decision 4); the
 * partial index `access_grants_tenant_user_standing_idx` serves it.
 */
export async function listStandingGrantsOfUser(
  tx: TenantTx,
  userId: string,
): Promise<AccessGrant[]> {
  const rows = await tx
    .select()
    .from(accessGrants)
    .where(and(eq(accessGrants.userId, userId), isNull(accessGrants.revokedAt)))
    .orderBy(asc(accessGrants.grantedAt), asc(accessGrants.id));
  return rows.map(rowToAccessGrant);
}

/** Every standing grant held at the group itself, whoever holds it. */
export async function listStandingGrantsAtGroup(tx: TenantTx): Promise<AccessGrant[]> {
  const rows = await tx
    .select()
    .from(accessGrants)
    .where(and(eq(accessGrants.placeKind, 'group'), isNull(accessGrants.revokedAt)))
    .orderBy(asc(accessGrants.grantedAt), asc(accessGrants.id));
  return rows.map(rowToAccessGrant);
}

/**
 * Take a standing grant back. `revoked_at` is the database's clock: it
 * records when the row was marked and is compared with nothing. Returns
 * the row as it then is, or `null` when it was not standing.
 */
export async function revokeAccessGrantRow(
  tx: TenantTx,
  id: AccessGrantId,
  revokedBy: string,
): Promise<AccessGrant | null> {
  const updated = await tx
    .update(accessGrants)
    .set({ revokedAt: sql`now()`, revokedBy, updatedAt: sql`now()` })
    .where(and(eq(accessGrants.id, id), isNull(accessGrants.revokedAt)))
    .returning();
  const row = updated[0];
  return row ? rowToAccessGrant(row) : null;
}
