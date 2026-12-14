import { HOUSEKEEPING_ISSUE_MAX_LENGTH } from '@bi/accommodation';
import {
  type InvalidIdError,
  type Result,
  type StaffMemberId,
  err,
  isOk,
  ok,
  parseStaffMemberId,
} from '@bi/core';
import { z } from 'zod';

/**
 * Request validation for housekeeping tasks, in the usual two stages:
 * Zod for shape, then the domain parser for the staff member's id.
 */

type InvalidBody = { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] };

// -----------------------------------------------------------------------------
// POST .../housekeeping/tasks/:id/assign
// -----------------------------------------------------------------------------

// `null` gives the task to nobody. The key must be there: a body
// without it says nothing about who.
const assignBodySchema = z.object({ staffMemberId: z.string().nullable() }).strict();

export function parseAssignTaskBody(
  raw: unknown,
): Result<
  { staffMemberId: StaffMemberId | null },
  InvalidBody | { kind: 'InvalidStaffMemberId'; details: InvalidIdError }
> {
  const shape = assignBodySchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  if (shape.data.staffMemberId === null) return ok({ staffMemberId: null });
  const id = parseStaffMemberId(shape.data.staffMemberId);
  if (!isOk(id)) return err({ kind: 'InvalidStaffMemberId', details: id.error });
  return ok({ staffMemberId: id.value });
}

// -----------------------------------------------------------------------------
// POST .../housekeeping/tasks/:id/complete
// -----------------------------------------------------------------------------

/** What the clean found, trimmed here. A body may be left out altogether. */
const completeBodySchema = z
  .object({ issue: z.string().trim().min(1).max(HOUSEKEEPING_ISSUE_MAX_LENGTH).optional() })
  .strict();

export function parseCompleteTaskBody(raw: unknown): Result<{ issue?: string }, InvalidBody> {
  const shape = completeBodySchema.safeParse(raw ?? {});
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  return ok(shape.data.issue === undefined ? {} : { issue: shape.data.issue });
}
