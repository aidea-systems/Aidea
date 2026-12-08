import { createHash, randomBytes } from 'node:crypto';
import type { BusinessUnitId, StaffMemberId, StaffSessionId } from '@bi/core';
import type { staffSessions } from '../infrastructure/db/tables/staff-sessions.js';

/**
 * How long a session lasts when nobody logs out: 16 hours. A safety net
 * for a tablet left logged in, not a working rule; no shift is that
 * long. Sessions normally end by log-out.
 */
export const STAFF_SESSION_MAX_AGE_MS = 16 * 60 * 60 * 1000;

/**
 * Why a session ended. Paired with the DB CHECK
 * `staff_sessions_ended_reason_check` (migration 0006); see the comment
 * there for what adding a reason involves (ADR 0012).
 */
export const STAFF_SESSION_END_REASONS = ['logout', 'pin_changed'] as const;
export type StaffSessionEndReason = (typeof STAFF_SESSION_END_REASONS)[number];

/**
 * A staff member logged in at a business unit. See docs/modules/org.md
 * "StaffSession".
 *
 * There is no token and no token hash here, on purpose: this is the
 * shape that leaves the package. The token exists only in the answer of
 * `startStaffSession` and in the requests that carry it.
 */
export type StaffSession = {
  readonly id: StaffSessionId;
  readonly tenantId: string;
  readonly staffMemberId: StaffMemberId;
  readonly businessUnitId: BusinessUnitId;
  readonly startedAt: Date;
  readonly expiresAt: Date;
  readonly endedAt: Date | null;
  readonly endedReason: StaffSessionEndReason | null;
};

/**
 * The longest token `hashStaffSessionToken` is given. A real token is
 * 43 characters; the limit only keeps an attacker from making the
 * server hash megabytes.
 */
export const STAFF_SESSION_TOKEN_MAX_LENGTH = 128;

/**
 * A new session token: 32 random bytes from the operating system's
 * generator, as 43 URL-safe characters. Unguessable, so it needs no
 * lockout and its hash needs no work factor.
 */
export function newStaffSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

/** What is stored and looked up in place of the token: its SHA-256, as 64 hex characters. */
export function hashStaffSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function endReasonFromDb(raw: string | null, rowId: string): StaffSessionEndReason | null {
  if (raw === null) return null;
  const known = (STAFF_SESSION_END_REASONS as readonly string[]).includes(raw);
  if (!known) {
    // The column has a CHECK, so this is a broken invariant, not bad input.
    throw new Error(
      `staff_sessions.ended_reason: expected one of ${STAFF_SESSION_END_REASONS.join('|')}, got ${JSON.stringify(raw)} on row ${rowId}`,
    );
  }
  return raw as StaffSessionEndReason;
}

/** Row to domain mapper. Leaves the token hash behind. */
export function rowToStaffSession(row: typeof staffSessions.$inferSelect): StaffSession {
  return {
    id: row.id,
    tenantId: row.tenantId,
    staffMemberId: row.staffMemberId,
    businessUnitId: row.businessUnitId,
    startedAt: row.startedAt,
    expiresAt: row.expiresAt,
    endedAt: row.endedAt,
    endedReason: endReasonFromDb(row.endedReason, row.id),
  };
}
