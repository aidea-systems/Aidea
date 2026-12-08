import type { BusinessUnitId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { STAFF_SESSION_TOKEN_MAX_LENGTH, hashStaffSessionToken } from '../domain/staff-session.js';
import {
  endStaffSessionRow,
  findOpenStaffSessionByTokenHash,
} from '../infrastructure/repositories/staff-session-repository.js';

export type EndStaffSessionInput = {
  businessUnitId: BusinessUnitId;
  token: string;
};

/**
 * Log out: end the session this token belongs to, at this business
 * unit. See "StaffSession" in docs/modules/org.md.
 *
 * There is nothing to report back. A token that names no open session
 * here (never existed, already ended, another venue's) is not an
 * error, and the caller cannot tell the cases apart, so the call cannot
 * be used to test tokens. An expired session is ended too; that only
 * records that someone logged out of it.
 */
export async function endStaffSession(db: Database, input: EndStaffSessionInput): Promise<void> {
  if (input.token.length === 0 || input.token.length > STAFF_SESSION_TOKEN_MAX_LENGTH) {
    return;
  }
  const tokenHash = hashStaffSessionToken(input.token);
  await withTenantTx(db, async (tx) => {
    const session = await findOpenStaffSessionByTokenHash(tx, tokenHash);
    if (session === null || session.businessUnitId !== input.businessUnitId) return;
    await endStaffSessionRow(tx, session.id, 'logout');
  });
}
