import type { BusinessUnitId, StaffMemberId, StaffSessionId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  type StaffSession,
  type StaffSessionEndReason,
  rowToStaffSession,
} from '../../domain/staff-session.js';
import { staffSessions } from '../db/tables/staff-sessions.js';

export type StaffSessionInsertData = {
  tenantId: string;
  staffMemberId: StaffMemberId;
  businessUnitId: BusinessUnitId;
  tokenHash: string;
  startedAt: Date;
  expiresAt: Date;
};

/** Store a new, open session. The caller has checked the PIN. */
export async function insertStaffSession(
  tx: TenantTx,
  data: StaffSessionInsertData,
): Promise<StaffSession> {
  const inserted = await tx.insert(staffSessions).values(data).returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertStaffSession: returning() yielded no row');
  }
  return rowToStaffSession(row);
}

/**
 * The session this token hash belongs to, if it has not been ended.
 * Whether it has expired, and whether its staff member may still work
 * at its business unit, is for the caller to decide.
 */
export async function findOpenStaffSessionByTokenHash(
  tx: TenantTx,
  tokenHash: string,
): Promise<StaffSession | null> {
  const rows = await tx
    .select()
    .from(staffSessions)
    .where(and(eq(staffSessions.tokenHash, tokenHash), isNull(staffSessions.endedAt)))
    .limit(1);
  const row = rows[0];
  return row ? rowToStaffSession(row) : null;
}

/**
 * End one open session. `ended_at` is the database's clock: it records
 * when the row was ended and is never compared with anything. A session
 * that is already ended is left as it is.
 */
export async function endStaffSessionRow(
  tx: TenantTx,
  id: StaffSessionId,
  reason: StaffSessionEndReason,
): Promise<void> {
  await tx
    .update(staffSessions)
    .set({ endedAt: sql`now()`, endedReason: reason })
    .where(and(eq(staffSessions.id, id), isNull(staffSessions.endedAt)));
}

/** End every open session of a staff member. Returns how many there were. */
export async function endOpenStaffSessionsOf(
  tx: TenantTx,
  staffMemberId: StaffMemberId,
  reason: StaffSessionEndReason,
): Promise<number> {
  const ended = await tx
    .update(staffSessions)
    .set({ endedAt: sql`now()`, endedReason: reason })
    .where(and(eq(staffSessions.staffMemberId, staffMemberId), isNull(staffSessions.endedAt)))
    .returning({ id: staffSessions.id });
  return ended.length;
}
