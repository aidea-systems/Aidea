import type { StaffSessionLookup } from '@bi/org-api';
import { resolveStaffSession } from '../services/resolve-staff-session.js';

/**
 * The org module's implementation of `StaffSessionLookup` from
 * `@bi/org-api`. The composition root hands this to modules that work
 * at a till; they never import it themselves.
 *
 * A thin adapter over `resolveStaffSession`, narrowed to what another
 * module may know about the person.
 */
export const staffSessionLookup: StaffSessionLookup = {
  async resolveStaffSession(tx, input) {
    const resolved = await resolveStaffSession(tx, input);
    if (resolved === null) return null;
    return {
      sessionId: resolved.session.id,
      staffMemberId: resolved.staffMember.id,
      name: resolved.staffMember.name,
      oib: resolved.staffMember.oib,
      permissions: resolved.staffMember.permissions,
    };
  },
};
