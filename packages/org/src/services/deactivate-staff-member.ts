import {
  type LifecycleHistoryEntry,
  type Result,
  type StaffMemberId,
  buildMetadataWithLifecycleEntry,
  err,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { StaffMember } from '../domain/staff-member.js';
import {
  findStaffMemberById,
  writeStaffMemberLifecycle,
} from '../infrastructure/repositories/staff-member-repository.js';

export type DeactivateStaffMemberError = { kind: 'StaffMemberNotFound'; id: StaffMemberId };

/**
 * Deactivate a staff member per ADR 0013: someone who has left.
 *
 * From then on their PIN is accepted nowhere and they are missing from
 * every venue's pick list. Their assignments and their PIN are kept, so
 * reactivating them restores things as they were.
 *
 * Idempotent: for someone already inactive nothing about the state
 * changes and the original `deactivated_at` is kept. A `reason`, when
 * given, is appended to `metadata.lifecycle_history` either way;
 * without one, a repeated call issues no UPDATE at all.
 */
export async function deactivateStaffMember(
  db: Database,
  id: StaffMemberId,
  reason?: string,
): Promise<Result<StaffMember, DeactivateStaffMemberError>> {
  type Outcome = Result<StaffMember, DeactivateStaffMemberError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const current = await findStaffMemberById(tx, id);
    if (current === null) {
      return err({ kind: 'StaffMemberNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = current.isActive;
    if (!stateChange && reasonValue === null) {
      return ok(current);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'deactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const metadata = buildMetadataWithLifecycleEntry(current.metadata, historyEntry);
    await writeStaffMemberLifecycle(tx, id, stateChange ? false : null, metadata);

    const refreshed = await findStaffMemberById(tx, id);
    if (refreshed === null) {
      throw new Error(`deactivateStaffMember: staff member ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
