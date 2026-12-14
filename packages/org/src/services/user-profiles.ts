import {
  type Result,
  type StaffMemberId,
  err,
  getCurrentTenantContext,
  isValidUuid,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import type { AccessGrant } from '../domain/access-grant.js';
import {
  USER_NAME_MAX_LENGTH,
  type UpdatableUserProfileFields,
  type UserName,
  type UserProfile,
  type UserWithGrants,
  isUserEmail,
  isUserName,
} from '../domain/user-profile.js';
import { findStaffMemberById } from '../infrastructure/repositories/staff-member-repository.js';
import {
  findUserProfile,
  findUserProfileOfStaffMember,
  insertUserProfileIfAbsent,
  isUserProfileStaffMemberUniqueViolation,
  listUserNameRows,
  listUsersWithGrants,
  lockUserProfile,
  updateUserProfileRow,
} from '../infrastructure/repositories/user-profile-repository.js';
import {
  type AccessGrantDeps,
  type GrantRoleError,
  type GrantRoleInput,
  grantRole,
} from './grant-role.js';

export type EnsureUserProfileInput = {
  /** The sign-in account, an id of Supabase Auth. */
  userId: string;
  displayName?: string;
  /** The address the person was added with. Personal data: never logged. */
  email?: string;
};

/**
 * Make sure a user has a profile in this tenant. See "UserProfile" in
 * docs/modules/org.md.
 *
 * For the command that adds a person and for the seed, which know the
 * person's address and perhaps a name. A name or an address is written
 * only where the profile has none: what an owner typed on the Users
 * screen is never overwritten by a second run of a command.
 *
 * Programming errors throw: a `userId` that is not a UUID, a name or an
 * address that is not trimmed or is too long. They come from a tool's
 * own arguments, checked there, never from a request.
 */
export async function ensureUserProfile(
  db: Database,
  input: EnsureUserProfileInput,
): Promise<UserProfile> {
  if (!isValidUuid(input.userId)) throw new Error('ensureUserProfile: userId is not a UUID');
  if (input.displayName !== undefined && !isUserName(input.displayName)) {
    throw new Error('ensureUserProfile: the name is empty, untrimmed or too long');
  }
  if (input.email !== undefined && !isUserEmail(input.email)) {
    throw new Error('ensureUserProfile: the address is untrimmed, too short or too long');
  }

  const { tenantId } = getCurrentTenantContext();
  return withTenantTx(db, async (tx) => {
    const profile = await insertUserProfileIfAbsent(tx, {
      tenantId,
      userId: input.userId,
      displayName: input.displayName ?? null,
      email: input.email ?? null,
    });
    const fill: { displayName?: string; email?: string } = {};
    if (profile.displayName === null && input.displayName !== undefined) {
      fill.displayName = input.displayName;
    }
    if (profile.email === null && input.email !== undefined) {
      fill.email = input.email;
    }
    return updateUserProfileRow(tx, input.userId, fill);
  });
}

export type UpdateUserProfileError =
  | { kind: 'UserNotFound'; userId: string }
  | { kind: 'InvalidUserName'; maxLength: number }
  | { kind: 'StaffMemberNotFound'; staffMemberId: StaffMemberId }
  | { kind: 'StaffMemberAlreadyLinked'; staffMemberId: StaffMemberId; userId: string };

/**
 * Change a user's name or the staff member they are (ADR 0013: a
 * partial update over `UpdatableUserProfileFields`; `null` clears; an
 * empty change returns the profile as it is).
 *
 * `UserNotFound` also covers a user of another tenant. A staff member
 * that is missing, in another tenant or inactive is
 * `StaffMemberNotFound`: the three must not be told apart. A staff
 * member can be at most one user; the check here gives the other
 * user's id, and the unique index stops two links that race.
 */
export async function updateUserProfile(
  db: Database,
  userId: string,
  fields: Partial<UpdatableUserProfileFields>,
): Promise<Result<UserProfile, UpdateUserProfileError>> {
  if (!isValidUuid(userId)) return err({ kind: 'UserNotFound', userId });
  if (
    fields.displayName !== undefined &&
    fields.displayName !== null &&
    !isUserName(fields.displayName)
  ) {
    return err({ kind: 'InvalidUserName', maxLength: USER_NAME_MAX_LENGTH });
  }

  try {
    return await withTenantTx(db, async (tx) => {
      const profile = await lockUserProfile(tx, userId);
      if (profile === null) return err({ kind: 'UserNotFound', userId });

      const { staffMemberId } = fields;
      if (staffMemberId !== undefined && staffMemberId !== null) {
        if (staffMemberId !== profile.staffMemberId) {
          const staffMember = await findStaffMemberById(tx, staffMemberId);
          if (staffMember === null || !staffMember.isActive) {
            return err({ kind: 'StaffMemberNotFound', staffMemberId });
          }
          const other = await findUserProfileOfStaffMember(tx, staffMemberId);
          if (other !== null && other.userId !== userId) {
            return err({ kind: 'StaffMemberAlreadyLinked', staffMemberId, userId: other.userId });
          }
        }
      }

      const change: Partial<UpdatableUserProfileFields> = {};
      if (fields.displayName !== undefined) change.displayName = fields.displayName;
      if (staffMemberId !== undefined) change.staffMemberId = staffMemberId;
      return ok(await updateUserProfileRow(tx, userId, change));
    });
  } catch (e) {
    // Two links to one staff member raced past the check above; the
    // index refused the second. Its transaction is gone; say who won.
    const staffMemberId = fields.staffMemberId;
    if (isUserProfileStaffMemberUniqueViolation(e) && staffMemberId != null) {
      const other = await withTenantTx(db, (tx) => findUserProfileOfStaffMember(tx, staffMemberId));
      return err({
        kind: 'StaffMemberAlreadyLinked',
        staffMemberId,
        userId: other?.userId ?? userId,
      });
    }
    throw e;
  }
}

/** Every user of the tenant with what they hold, by name. No paging: an organisation has a handful. */
export function listUsers(tx: TenantTx): Promise<UserWithGrants[]> {
  return listUsersWithGrants(tx);
}

/** Each user's id and name, for screens that say who did something. */
export function listUserNames(tx: TenantTx): Promise<UserName[]> {
  return listUserNameRows(tx);
}

/** The caller's own profile with their staff member's name, or `null` when they have none. */
export async function findUserWithStaffMember(
  tx: TenantTx,
  userId: string,
): Promise<Pick<UserWithGrants, 'profile' | 'staffMember'> | null> {
  const profile = await findUserProfile(tx, userId);
  if (profile === null) return null;
  if (profile.staffMemberId === null) return { profile, staffMember: null };
  const staffMember = await findStaffMemberById(tx, profile.staffMemberId);
  return {
    profile,
    staffMember: staffMember === null ? null : { id: staffMember.id, name: staffMember.name },
  };
}

export type GrantRoleToUserError = { kind: 'UserNotFound'; userId: string } | GrantRoleError;

/**
 * Hand a role to a user of the organisation: `grantRole` behind one more
 * check, that the user has a profile here (ADR 0026, decision 11). For
 * callers that take the user from a request, so that a role cannot be
 * handed to an id that names nobody.
 */
export async function grantRoleToUser(
  db: Database,
  deps: AccessGrantDeps,
  input: GrantRoleInput,
): Promise<Result<AccessGrant, GrantRoleToUserError>> {
  if (!isValidUuid(input.userId)) return err({ kind: 'UserNotFound', userId: input.userId });
  const profile = await withTenantTx(db, (tx) => findUserProfile(tx, input.userId));
  if (profile === null) return err({ kind: 'UserNotFound', userId: input.userId });
  return grantRole(db, deps, input);
}
