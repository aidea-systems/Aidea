import type { StaffMemberId } from '@bi/core';
import type { userProfiles } from '../infrastructure/db/tables/user-profiles.js';
import type { AccessGrant } from './access-grant.js';

/**
 * The longest name a user can be given. Paired with the DB CHECK
 * `user_profiles_display_name_check` (migration 0008).
 */
export const USER_NAME_MAX_LENGTH = 120;

/**
 * The longest address kept on a profile; an address has at least three
 * characters. Paired with the DB CHECK `user_profiles_email_check`.
 */
export const USER_EMAIL_MAX_LENGTH = 254;
export const USER_EMAIL_MIN_LENGTH = 3;

/**
 * What the organisation knows about a signed-in user. See
 * docs/modules/org.md "UserProfile" and ADR 0026, decision 11.
 *
 * `email` is the address the person was added with, kept to be shown.
 * It is personal data: never log it.
 */
export type UserProfile = {
  readonly tenantId: string;
  readonly userId: string;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly staffMemberId: StaffMemberId | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * The fields of a profile that can be changed after it is made
 * (ADR 0013). Each takes `null` to clear. The address is not among
 * them: it is written once, when the person is added.
 */
export type UpdatableUserProfileFields = {
  displayName: string | null;
  staffMemberId: StaffMemberId | null;
};

/** A user as an owner's list shows them: the profile, the staff member's name, and what they hold. */
export type UserWithGrants = {
  readonly profile: UserProfile;
  readonly staffMember: { readonly id: StaffMemberId; readonly name: string } | null;
  readonly grants: readonly AccessGrant[];
};

/** A user's id and the name to show for it, or `null` when nobody has given one. */
export type UserName = {
  readonly userId: string;
  readonly name: string | null;
};

/**
 * Is this a name a profile can hold? Trimmed by the caller; this checks
 * what the database checks, so that a refusal is a typed error and not
 * a constraint violation.
 */
export function isUserName(value: string): boolean {
  return value === value.trim() && value.length >= 1 && value.length <= USER_NAME_MAX_LENGTH;
}

/** The same for an address: trimmed, and of a length the column takes. Its shape is not judged. */
export function isUserEmail(value: string): boolean {
  return (
    value === value.trim() &&
    value.length >= USER_EMAIL_MIN_LENGTH &&
    value.length <= USER_EMAIL_MAX_LENGTH
  );
}

export function rowToUserProfile(row: typeof userProfiles.$inferSelect): UserProfile {
  return {
    tenantId: row.tenantId,
    userId: row.userId,
    displayName: row.displayName,
    email: row.email,
    staffMemberId: row.staffMemberId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
