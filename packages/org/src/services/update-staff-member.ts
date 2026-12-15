import {
  type Oib,
  type Result,
  type StaffMemberId,
  err,
  getCurrentTenantContext,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { StaffMember, UpdatableStaffMemberFields } from '../domain/staff-member.js';
import {
  type UpdatableStaffMemberRowFields,
  findStaffMemberById,
  isStaffNameUniqueViolation,
  isStaffOibUniqueViolation,
  replaceStaffAssignments,
  updateStaffMemberFields,
} from '../infrastructure/repositories/staff-member-repository.js';
import { type StaffAssignmentError, checkNewAssignments } from './create-staff-member.js';

export type UpdateStaffMemberError =
  | StaffAssignmentError
  | { kind: 'StaffMemberNotFound'; id: StaffMemberId }
  | { kind: 'CannotUpdateInactiveStaffMember'; id: StaffMemberId }
  | { kind: 'StaffNameAlreadyExists'; name: string }
  | { kind: 'StaffOibAlreadyExists'; oib: Oib };

/**
 * Apply a partial update to a staff member per ADR 0013: `name`, `oib`,
 * `businessUnitIds`, `permissions` and/or `metadata`. The PIN is changed with
 * `setStaffPin`, not here.
 *
 * `businessUnitIds` is the whole list. A unit that is being newly
 * assigned must exist in the tenant and be active; one the person is
 * already assigned to is kept without a check, so an assignment
 * survives its unit being deactivated. A unit left out is un-assigned.
 *
 * `oib: null` removes the OIB. `metadata` replaces wholesale. An
 * inactive staff member is rejected; reactivate them first. An empty
 * `fields` object returns the current state.
 */
export async function updateStaffMember(
  db: Database,
  id: StaffMemberId,
  fields: Partial<UpdatableStaffMemberFields>,
): Promise<Result<StaffMember, UpdateStaffMemberError>> {
  try {
    type Outcome = Result<StaffMember, UpdateStaffMemberError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const current = await findStaffMemberById(tx, id);
      if (current === null) {
        return err({ kind: 'StaffMemberNotFound', id });
      }
      if (!current.isActive) {
        return err({ kind: 'CannotUpdateInactiveStaffMember', id });
      }

      if (fields.businessUnitIds !== undefined) {
        const alreadyAssigned = new Set(current.businessUnitIds);
        const added = fields.businessUnitIds.filter((unitId) => !alreadyAssigned.has(unitId));
        const assignmentError = await checkNewAssignments(tx, added);
        if (assignmentError !== null) return err(assignmentError);
      }

      const rowFields: UpdatableStaffMemberRowFields = {};
      if (fields.name !== undefined) rowFields.name = fields.name;
      if (fields.oib !== undefined) rowFields.oib = fields.oib;
      if (fields.permissions !== undefined) rowFields.permissions = fields.permissions;
      if (fields.metadata !== undefined) rowFields.metadata = fields.metadata;
      await updateStaffMemberFields(tx, id, rowFields);

      if (fields.businessUnitIds !== undefined) {
        await replaceStaffAssignments(tx, ctx.tenantId, id, fields.businessUnitIds);
      }

      const refreshed = await findStaffMemberById(tx, id);
      if (refreshed === null) {
        throw new Error(`updateStaffMember: staff member ${id} disappeared mid-transaction`);
      }
      return ok(refreshed);
    });
  } catch (e: unknown) {
    if (isStaffNameUniqueViolation(e) && fields.name !== undefined) {
      return err({ kind: 'StaffNameAlreadyExists', name: fields.name });
    }
    if (isStaffOibUniqueViolation(e) && fields.oib !== undefined && fields.oib !== null) {
      return err({ kind: 'StaffOibAlreadyExists', oib: fields.oib });
    }
    throw e;
  }
}
