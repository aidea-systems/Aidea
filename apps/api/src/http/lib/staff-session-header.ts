import { STAFF_SESSION_TOKEN_MAX_LENGTH } from '@bi/org';
import type { FastifyRequest } from 'fastify';

/**
 * The header in which a till sends the token of the staff session it is
 * working in (docs/modules/org.md, "StaffSession"). The tablet's own
 * sign-in travels in `Authorization` as always; this says which person
 * is standing at it.
 */
export const STAFF_SESSION_HEADER = 'x-staff-session';

/**
 * The token a request carries, or `null` when it carries none that
 * could be one (absent, sent twice, empty or too long).
 *
 * Whether the token names a valid session is not decided here. Never
 * log the value.
 */
export function readStaffSessionToken(request: FastifyRequest): string | null {
  const raw = request.headers[STAFF_SESSION_HEADER];
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > STAFF_SESSION_TOKEN_MAX_LENGTH) return null;
  return raw;
}
