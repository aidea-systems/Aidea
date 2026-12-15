/**
 * Public API of the org module.
 *
 * This package contains only types and interfaces - no implementation -
 * and the closed list of staff permissions, which several modules read.
 * Other modules import from here. The implementation in @bi/org is
 * wired in at the composition root (apps/api).
 *
 * Entries are added when another module needs them.
 */

export type { BusinessUnitLookup, BusinessUnitSummary } from './business-unit-lookup.js';
export type { StaffSessionHolder, StaffSessionLookup } from './staff-session-lookup.js';
export type { StaffAtUnit, StaffDirectory } from './staff-directory.js';
export { STAFF_PERMISSIONS, type StaffPermission, isStaffPermission } from './staff-permission.js';
