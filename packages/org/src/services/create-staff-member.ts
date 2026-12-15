import {
  type BusinessUnitId,
  type Oib,
  type Result,
  err,
  getCurrentTenantContext,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import type { StaffPermission } from '@bi/org-api';
import { type Pin, hashPin } from '../domain/pin.js';
import type { StaffMember } from '../domain/staff-member.js';
import { findBusinessUnitById } from '../infrastructure/repositories/business-unit-repository.js';
import {
  findStaffMemberById,
  insertStaffMember,
  isStaffNameUniqueViolation,
  isStaffOibUniqueViolation,
  replaceStaffAssignments,
} from '../infrastructure/repositories/staff-member-repository.js';

/**
 * `name` must already be trimmed. `pin` is a parsed `Pin`. `oib`
 * defaults to none, `businessUnitIds` to none (the person exists but
 * cannot identify themselves anywhere yet), `permissions` to none (ADR
 * 0026, decision 16: an owner hands them out), `metadata` to `{}`.
 */
export type CreateStaffMemberInput = {
  name: string;
  pin: Pin;
  oib?: Oib;
  businessUnitIds?: readonly BusinessUnitId[];
  permissions?: readonly StaffPermission[];
  metadata?: Record<string, unknown>;
};

/** What can be wrong with a business unit a staff member is being assigned to. */
export type StaffAssignmentError =
  | { kind: 'BusinessUnitNotFound'; businessUnitId: BusinessUnitId }
  | { kind: 'BusinessUnitInactive'; businessUnitId: BusinessUnitId };

export type CreateStaffMemberError =
  | StaffAssignmentError
  | { kind: 'StaffNameAlreadyExists'; name: string }
  | { kind: 'StaffOibAlreadyExists'; oib: Oib };

/**
 * The rule for a business unit that is being newly assigned: it exists
 * in the caller's tenant (the lookup runs under RLS, which is what
 * keeps another tenant's unit out) and is active. Returns the first
 * problem, or `null`. Shared with `updateStaffMember`.
 */
export async function checkNewAssignments(
  tx: TenantTx,
  businessUnitIds: readonly BusinessUnitId[],
): Promise<StaffAssignmentError | null> {
  for (const businessUnitId of new Set(businessUnitIds)) {
    const unit = await findBusinessUnitById(tx, businessUnitId);
    if (unit === null) {
      return { kind: 'BusinessUnitNotFound', businessUnitId };
    }
    if (!unit.isActive) {
      return { kind: 'BusinessUnitInactive', businessUnitId };
    }
  }
  return null;
}

/**
 * Create a staff member. See docs/modules/org.md "StaffMember".
 *
 * The PIN is hashed before the transaction opens and only the hash is
 * written. The name must be free in the tenant (ignoring letter case,
 * counting deactivated staff), and so must the OIB if one is given.
 *
 * Anyone signed in to the tenant may do this today; roles are not
 * enforced yet.
 */
export async function createStaffMember(
  db: Database,
  input: CreateStaffMemberInput,
): Promise<Result<StaffMember, CreateStaffMemberError>> {
  const pinHash = await hashPin(input.pin);
  const businessUnitIds = input.businessUnitIds ?? [];

  try {
    type Outcome = Result<StaffMember, CreateStaffMemberError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const assignmentError = await checkNewAssignments(tx, businessUnitIds);
      if (assignmentError !== null) return err(assignmentError);

      const id = await insertStaffMember(tx, {
        tenantId: ctx.tenantId,
        name: input.name,
        oib: input.oib ?? null,
        pinHash,
        permissions: input.permissions ?? [],
        metadata: input.metadata ?? {},
      });
      await replaceStaffAssignments(tx, ctx.tenantId, id, businessUnitIds);

      const created = await findStaffMemberById(tx, id);
      if (created === null) {
        throw new Error(`createStaffMember: staff member ${id} disappeared mid-transaction`);
      }
      return ok(created);
    });
  } catch (e: unknown) {
    if (isStaffNameUniqueViolation(e)) {
      return err({ kind: 'StaffNameAlreadyExists', name: input.name });
    }
    if (isStaffOibUniqueViolation(e) && input.oib !== undefined) {
      return err({ kind: 'StaffOibAlreadyExists', oib: input.oib });
    }
    throw e;
  }
}
