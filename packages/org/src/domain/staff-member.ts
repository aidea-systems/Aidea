import { type BusinessUnitId, type Oib, type StaffMemberId, isOk, parseOib } from '@bi/core';
import { type StaffPermission, isStaffPermission } from '@bi/org-api';
import type { staffMembers } from '../infrastructure/db/tables/staff-members.js';

/**
 * Longest allowed staff name. Paired with the DB CHECK
 * `staff_members_name_check` in migration 0003 (ADR 0012).
 */
export const STAFF_NAME_MAX_LENGTH = 120;

/**
 * Domain shape of a staff member: a person who works at the tenant's
 * venues and identifies themselves with a PIN. See docs/modules/org.md
 * "StaffMember".
 *
 * There is no PIN and no PIN hash here, on purpose: this is the shape
 * that leaves the package. `pinLockedUntil` is included because a
 * manager needs to see that someone is locked out; the count of wrong
 * attempts is not.
 *
 * `businessUnitIds` are the units the person is currently assigned to,
 * in no particular order.
 */
export type StaffMember = {
  readonly id: StaffMemberId;
  readonly tenantId: string;
  readonly name: string;
  readonly oib: Oib | null;
  readonly businessUnitIds: readonly BusinessUnitId[];
  readonly pinLockedUntil: Date | null;
  /** What the person may do beyond what everyone logged in may (ADR 0026, decision 16). */
  readonly permissions: readonly StaffPermission[];
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * The fields `updateStaffMember` may change (ADR 0013). The PIN is not
 * one of them; it has its own operation, `setStaffPin`.
 *
 * `oib: null` removes the OIB. `businessUnitIds` is the whole list: a
 * unit left out is un-assigned. `metadata` replaces wholesale.
 */
export type UpdatableStaffMemberFields = {
  name: string;
  oib: Oib | null;
  businessUnitIds: readonly BusinessUnitId[];
  /** The whole set: a permission left out is taken away. */
  permissions: readonly StaffPermission[];
  metadata: Record<string, unknown>;
};

/**
 * Row to domain mapper. Drops `pin_hash` and `failed_pin_attempts`. The
 * OIB was validated before it was stored, so one that `parseOib` refuses
 * now is a broken invariant: throw.
 */
export function rowToStaffMember(
  row: typeof staffMembers.$inferSelect,
  businessUnitIds: readonly BusinessUnitId[],
): StaffMember {
  let oib: Oib | null = null;
  if (row.oib !== null) {
    const parsed = parseOib(row.oib);
    if (!isOk(parsed)) {
      throw new Error(`staff_members.oib: invalid OIB on row ${row.id}`);
    }
    oib = parsed.value;
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    name: row.name,
    oib,
    businessUnitIds,
    pinLockedUntil: row.pinLockedUntil,
    permissions: row.permissions.map((word) => {
      if (!isStaffPermission(word)) {
        throw new Error(`staff_members.permissions: unknown permission on row ${row.id}`);
      }
      return word;
    }),
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
