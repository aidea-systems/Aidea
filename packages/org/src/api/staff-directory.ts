import type { StaffAtUnit, StaffDirectory } from '@bi/org-api';
import { MAX_LIST_LIMIT } from '../infrastructure/repositories/business-unit-repository.js';
import {
  type StaffMemberCursor,
  listStaffMembers,
} from '../infrastructure/repositories/staff-member-repository.js';

/**
 * The org module's implementation of `StaffDirectory` from
 * `@bi/org-api`. The composition root hands this to modules that give
 * work to people; they never import it themselves.
 *
 * A thin adapter over the staff listing, narrowed to a name: nothing
 * else about a person leaves the module this way.
 */
export const staffDirectory: StaffDirectory = {
  async listStaffAtUnit(tx, businessUnitId) {
    const staff: StaffAtUnit[] = [];
    let cursor: StaffMemberCursor | null = null;
    do {
      const page = await listStaffMembers(
        tx,
        { includeInactive: false, businessUnitId },
        cursor,
        MAX_LIST_LIMIT,
      );
      staff.push(...page.staffMembers.map((member) => ({ id: member.id, name: member.name })));
      cursor = page.nextCursor;
    } while (cursor !== null);
    return staff;
  },
};
