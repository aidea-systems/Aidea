/**
 * Implementation of the org module (ADR 0018). See docs/modules/org.md.
 *
 * Other modules do not import from here; they use the interfaces in
 * `@bi/org-api`. `apps/api` imports from here at the composition root.
 */

export { orgModule } from './module.js';
export { businessUnitLookup } from './api/business-unit-lookup.js';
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
