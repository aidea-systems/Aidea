/**
 * Implementation of the org module (ADR 0018). See docs/modules/org.md.
 *
 * Other modules do not import from here; they use the interfaces in
 * `@bi/org-api`. `apps/api` imports from here at the composition root.
 */

export { orgModule } from './module.js';
export { businessUnitLookup } from './api/business-unit-lookup.js';
export { staffSessionLookup } from './api/staff-session-lookup.js';
export { staffDirectory } from './api/staff-directory.js';
export { orgMigrations } from './infrastructure/db/module-migrations.js';
export { businessUnits } from './infrastructure/db/tables/business-units.js';
export { businessUnitModules } from './infrastructure/db/tables/business-unit-modules.js';

export {
  BUSINESS_UNIT_ADDRESS_MAX_LENGTH,
  BUSINESS_UNIT_CITY_MAX_LENGTH,
  BUSINESS_UNIT_NAME_MAX_LENGTH,
  type BusinessUnit,
  DEFAULT_BUSINESS_UNIT_TIME_ZONE,
  type UpdatableBusinessUnitFields,
} from './domain/business-unit.js';
export { INDUSTRIES, type Industry, isIndustry } from './domain/industry.js';

export {
  type BusinessUnitCursor,
  type BusinessUnitListFilters,
  type BusinessUnitPage,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  findBusinessUnitById,
  listBusinessUnits,
} from './infrastructure/repositories/business-unit-repository.js';

export {
  type CreateBusinessUnitDeps,
  type CreateBusinessUnitError,
  type CreateBusinessUnitInput,
  createBusinessUnit,
} from './services/create-business-unit.js';
export {
  type UpdateBusinessUnitError,
  updateBusinessUnit,
} from './services/update-business-unit.js';
export {
  type DeactivateBusinessUnitError,
  deactivateBusinessUnit,
} from './services/deactivate-business-unit.js';
export {
  type ReactivateBusinessUnitError,
  reactivateBusinessUnit,
} from './services/reactivate-business-unit.js';

export type { ModuleState, SwitchHistoryEntry } from './domain/module-switch.js';
export { InvalidPresetError, type Preset, validatePresets } from './domain/preset.js';
export {
  type GetModuleStatesError,
  type ModuleSwitchDeps,
  getModuleStates,
} from './services/get-module-states.js';
export { type EnableModuleError, enableModule } from './services/enable-module.js';
export { type DisableModuleError, disableModule } from './services/disable-module.js';
export { type ModuleAccessError, checkModuleAccess } from './services/check-module-access.js';

// Staff. Nothing exported here carries a PIN or a PIN hash except the
// `Pin` type itself, which callers need to pass a parsed PIN in.
export { staffMembers } from './infrastructure/db/tables/staff-members.js';
export { staffBusinessUnits } from './infrastructure/db/tables/staff-business-units.js';
export {
  STAFF_NAME_MAX_LENGTH,
  type StaffMember,
  type UpdatableStaffMemberFields,
} from './domain/staff-member.js';
export {
  type InvalidPinError,
  MAX_FAILED_PIN_ATTEMPTS,
  PIN_LOCKOUT_MS,
  PIN_MAX_LENGTH,
  PIN_MIN_LENGTH,
  type Pin,
  parsePin,
} from './domain/pin.js';
export {
  type StaffMemberCursor,
  type StaffMemberListFilters,
  type StaffMemberPage,
  findStaffMemberById,
  listStaffMembers,
} from './infrastructure/repositories/staff-member-repository.js';
export {
  type CreateStaffMemberError,
  type CreateStaffMemberInput,
  type StaffAssignmentError,
  createStaffMember,
} from './services/create-staff-member.js';
export {
  type UpdateStaffMemberError,
  updateStaffMember,
} from './services/update-staff-member.js';
export { type SetStaffPinError, setStaffPin } from './services/set-staff-pin.js';
export {
  type DeactivateStaffMemberError,
  deactivateStaffMember,
} from './services/deactivate-staff-member.js';
export {
  type ReactivateStaffMemberError,
  reactivateStaffMember,
} from './services/reactivate-staff-member.js';
export {
  type VerifyStaffPinDeps,
  type VerifyStaffPinError,
  type VerifyStaffPinInput,
  verifyStaffPin,
} from './services/verify-staff-pin.js';

// Staff sessions. A session's token is returned once, by
// `startStaffSession`; nothing else exported here carries it or its hash.
export { staffSessions } from './infrastructure/db/tables/staff-sessions.js';
export {
  STAFF_SESSION_MAX_AGE_MS,
  STAFF_SESSION_TOKEN_MAX_LENGTH,
  type StaffSession,
  type StaffSessionEndReason,
} from './domain/staff-session.js';
export {
  type StartOwnStaffSessionError,
  type StartedStaffSession,
  startOwnStaffSession,
  startStaffSession,
} from './services/start-staff-session.js';
export {
  type ResolveStaffSessionInput,
  type ResolvedStaffSession,
  resolveStaffSession,
} from './services/resolve-staff-session.js';
export { type EndStaffSessionInput, endStaffSession } from './services/end-staff-session.js';

// Access grants: a role a signed-in user holds at a place (ADR 0026).
// `org` stores and scopes them; which roles exist and what each allows
// is the composition root's list, handed over as `AccessRoles`.
export { accessGrants } from './infrastructure/db/tables/access-grants.js';
export {
  type AccessGrant,
  type AccessRoles,
  GRANT_PLACE_KINDS,
  type GrantPlace,
  type GrantPlaceKind,
  ROLE_ID_PATTERN,
  type UnitPlace,
  grantIsAtGroup,
  grantReachesCompany,
  grantReachesUnit,
  isRoleId,
} from './domain/access-grant.js';
export {
  findAccessGrantById,
  listStandingGrantsOfUser,
} from './infrastructure/repositories/access-grant-repository.js';
export {
  type AccessGrantDeps,
  type GrantRoleError,
  type GrantRoleInput,
  grantRole,
} from './services/grant-role.js';
export { type RevokeGrantError, revokeGrant } from './services/revoke-grant.js';

// User profiles: what the organisation knows about a signed-in user
// (ADR 0026, decision 11). `email` is personal data: never log it.
export { userProfiles } from './infrastructure/db/tables/user-profiles.js';
export {
  USER_EMAIL_MAX_LENGTH,
  USER_NAME_MAX_LENGTH,
  type UpdatableUserProfileFields,
  type UserName,
  type UserProfile,
  type UserWithGrants,
  isUserEmail,
  isUserName,
} from './domain/user-profile.js';
export {
  type EnsureUserProfileInput,
  type GrantRoleToUserError,
  type UpdateUserProfileError,
  ensureUserProfile,
  findUserWithStaffMember,
  grantRoleToUser,
  listUserNames,
  listUsers,
  updateUserProfile,
} from './services/user-profiles.js';

// The staff permissions are defined in @bi/org-api, where the modules that
// enforce them read them; re-exported for apps/api.
export { STAFF_PERMISSIONS, type StaffPermission, isStaffPermission } from '@bi/org-api';
// So are the departments, which `tasks` routes work by and the role list names.
export { DEPARTMENTS, type Department, isDepartment } from '@bi/org-api';
