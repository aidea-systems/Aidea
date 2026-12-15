/**
 * What a staff member may do beyond what everyone logged in at a venue
 * may (ADR 0026, decision 16). A closed list, read by the modules that
 * enforce it on the holder of a staff session:
 *
 *   - `cancel-receipts`: cancel a till receipt, and a hotel invoice,
 *     which is a till receipt. Asked by the till.
 *   - `take-back-cash`: reverse a cash movement. Asked by the till.
 *
 * The org module stores them. The database checks them against the
 * same list (org migration 0009, `staff_members_permissions_check`):
 * adding one is a change here, a migration that recreates that CHECK,
 * and the code that asks it.
 */
export const STAFF_PERMISSIONS = ['cancel-receipts', 'take-back-cash'] as const;
export type StaffPermission = (typeof STAFF_PERMISSIONS)[number];

/** Is this one of the staff permissions? */
export function isStaffPermission(value: string): value is StaffPermission {
  return (STAFF_PERMISSIONS as readonly string[]).includes(value);
}
