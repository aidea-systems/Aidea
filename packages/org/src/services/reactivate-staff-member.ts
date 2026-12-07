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

export type ReactivateStaffMemberError = { kind: 'StaffMemberNotFound'; id: StaffMemberId };

/**
 * Reactivate a staff member per ADR 0013. The mirror of
 * `deactivateStaffMember`, with the same idempotency.
 *
 * They come back with the assignments and the PIN they had. The name
 * and the OIB cannot collide on the way back: both unique indexes count
 * deactivated staff.
 */
export async function reactivateStaffMember(
  db: Database,
  id: StaffMemberId,
  reason?: string,
): Promise<Result<StaffMember, ReactivateStaffMemberError>> {
  type Outcome = Result<StaffMember, ReactivateStaffMemberError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const current = await findStaffMemberById(tx, id);
    if (current === null) {
      return err({ kind: 'StaffMemberNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = !current.isActive;
    if (!stateChange && reasonValue === null) {
      return ok(current);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'reactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const metadata = buildMetadataWithLifecycleEntry(current.metadata, historyEntry);
    await writeStaffMemberLifecycle(tx, id, stateChange ? true : null, metadata);

    const refreshed = await findStaffMemberById(tx, id);
    if (refreshed === null) {
      throw new Error(`reactivateStaffMember: staff member ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
