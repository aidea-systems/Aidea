import type { BusinessUnitId, Oib, StaffMemberId, StaffSessionId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { StaffPermission } from './staff-permission.js';

/**
 * Who a staff session belongs to: what another module is allowed to
 * know about the person standing at the till.
 *
 * `name` is what a receipt shows as its operator. `oib` may be null:
 * whether a staff member without one may do something is the calling
 * module's rule. So is what a permission allows.
 */
export type StaffSessionHolder = {
  readonly sessionId: StaffSessionId;
  readonly staffMemberId: StaffMemberId;
  readonly name: string;
  readonly oib: Oib | null;
  /**
   * What the person may do beyond what everyone logged in may (ADR
   * 0026, decision 16). Read when the session is resolved, so a
   * permission taken away stops working at the next request.
   */
  readonly permissions: readonly StaffPermission[];
};

/**
 * How a module that works at a till learns who is logged in there.
 *
 * Staff log in once with their PIN and get a session token (the org
 * module's own routes do that); requests then carry the token, never
 * the PIN. A module hands the token to `resolveStaffSession` together
 * with the business unit it is working in and the current time.
 *
 * It runs on the caller's open tenant transaction and writes nothing.
 *
 * The implementation lives in `@bi/org` and is supplied by the
 * composition root.
 */
export type StaffSessionLookup = {
  /**
   * The holder of the valid session this token names at this business
   * unit, or `null`. `null` covers every reason alike (no such token,
   * logged out, expired, another venue, person or venue no longer
   * active); the caller is not told which, and should ask the person to
   * log in again.
   *
   * `token` is whatever the request carried; it need not be checked
   * first. Never log it.
   */
  resolveStaffSession(
    tx: TenantTx,
    input: { businessUnitId: BusinessUnitId; token: string; now: Date },
  ): Promise<StaffSessionHolder | null>;
};
