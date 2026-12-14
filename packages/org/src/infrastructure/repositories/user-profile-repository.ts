import type { StaffMemberId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { asc, eq, isNull, sql } from 'drizzle-orm';
import { rowToAccessGrant } from '../../domain/access-grant.js';
import {
  type UserName,
  type UserProfile,
  type UserWithGrants,
  rowToUserProfile,
} from '../../domain/user-profile.js';
import { accessGrants } from '../db/tables/access-grants.js';
import { staffMembers } from '../db/tables/staff-members.js';
import { userProfiles } from '../db/tables/user-profiles.js';

/** A user's profile in the caller's tenant, or `null`. */
export async function findUserProfile(tx: TenantTx, userId: string): Promise<UserProfile | null> {
  const rows = await tx.select().from(userProfiles).where(eq(userProfiles.userId, userId)).limit(1);
  const row = rows[0];
  return row ? rowToUserProfile(row) : null;
}

/** The same, with a row lock held until the transaction ends: for a read that a write will follow. */
export async function lockUserProfile(tx: TenantTx, userId: string): Promise<UserProfile | null> {
  const rows = await tx
    .select()
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1)
    .for('update');
  const row = rows[0];
  return row ? rowToUserProfile(row) : null;
}

/**
 * Make a profile if the user has none. Returns the profile as it then
 * is. Two calls at once make one row: the second waits on the primary
 * key and then does nothing.
 */
export async function insertUserProfileIfAbsent(
  tx: TenantTx,
  data: { tenantId: string; userId: string; displayName: string | null; email: string | null },
): Promise<UserProfile> {
  await tx.insert(userProfiles).values(data).onConflictDoNothing();
  const profile = await lockUserProfile(tx, data.userId);
  if (profile === null) {
    throw new Error('insertUserProfileIfAbsent: the profile is not there after the insert');
  }
  return profile;
}

/** Write the given columns of a profile. An empty change writes nothing. */
export async function updateUserProfileRow(
  tx: TenantTx,
  userId: string,
  fields: Partial<{
    displayName: string | null;
    email: string | null;
    staffMemberId: StaffMemberId | null;
  }>,
): Promise<UserProfile> {
  if (Object.keys(fields).length === 0) {
    const current = await findUserProfile(tx, userId);
    if (current === null) throw new Error('updateUserProfileRow: no such profile');
    return current;
  }
  const updated = await tx
    .update(userProfiles)
    .set({ ...fields, updatedAt: sql`now()` })
    .where(eq(userProfiles.userId, userId))
    .returning();
  const row = updated[0];
  if (!row) throw new Error('updateUserProfileRow: no such profile');
  return rowToUserProfile(row);
}

/** The user a staff member is linked to, if any. */
export async function findUserProfileOfStaffMember(
  tx: TenantTx,
  staffMemberId: StaffMemberId,
): Promise<UserProfile | null> {
  const rows = await tx
    .select()
    .from(userProfiles)
    .where(eq(userProfiles.staffMemberId, staffMemberId))
    .limit(1);
  const row = rows[0];
  return row ? rowToUserProfile(row) : null;
}

export function isUserProfileStaffMemberUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'user_profiles_staff_member_unique';
}

/**
 * Every user of the tenant with the name of their staff member and
 * their standing grants. Two queries, whatever the number of users.
 *
 * In the order a list shows them: by name, the nameless after the
 * named, then by address, then by id so that the order is total.
 */
export async function listUsersWithGrants(tx: TenantTx): Promise<UserWithGrants[]> {
  const rows = await tx
    .select({ profile: userProfiles, staffName: staffMembers.name })
    .from(userProfiles)
    .leftJoin(staffMembers, eq(staffMembers.id, userProfiles.staffMemberId))
    .orderBy(
      sql`lower(${userProfiles.displayName}) asc nulls last`,
      sql`lower(${userProfiles.email}) asc nulls last`,
      asc(userProfiles.userId),
    );
  const grantRows = await tx
    .select()
    .from(accessGrants)
    .where(isNull(accessGrants.revokedAt))
    .orderBy(asc(accessGrants.grantedAt), asc(accessGrants.id));
  const grants = grantRows.map(rowToAccessGrant);

  return rows.map(({ profile, staffName }) => ({
    profile: rowToUserProfile(profile),
    staffMember:
      profile.staffMemberId !== null && staffName !== null
        ? { id: profile.staffMemberId, name: staffName }
        : null,
    grants: grants.filter((grant) => grant.userId === profile.userId),
  }));
}

/** Each user's id and name, and nothing else about them. */
export async function listUserNameRows(tx: TenantTx): Promise<UserName[]> {
  const rows = await tx
    .select({ userId: userProfiles.userId, name: userProfiles.displayName })
    .from(userProfiles)
    .orderBy(asc(userProfiles.userId));
  return rows;
}
