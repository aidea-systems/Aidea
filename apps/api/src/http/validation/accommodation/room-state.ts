import {
  ROOM_HOUSEKEEPING_STATUSES,
  ROOM_OUT_OF_ORDER_REASON_MAX_LENGTH,
  type RoomHousekeepingStatus,
} from '@bi/accommodation';
import { type Result, err, ok } from '@bi/core';
import { z } from 'zod';

/**
 * Request bodies for the state of a room: how clean it is, and taking
 * it out of order. The reason is trimmed here, so the service stores it
 * as it arrives.
 */

type InvalidBody = { kind: 'InvalidBody'; issues: z.core.$ZodIssue[] };

const housekeepingStatusSchema = z.object({ status: z.enum(ROOM_HOUSEKEEPING_STATUSES) }).strict();

export function parseHousekeepingStatusBody(
  raw: unknown,
): Result<{ status: RoomHousekeepingStatus }, InvalidBody> {
  const shape = housekeepingStatusSchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  return ok({ status: shape.data.status });
}

const outOfOrderSchema = z
  .object({ reason: z.string().trim().min(1).max(ROOM_OUT_OF_ORDER_REASON_MAX_LENGTH) })
  .strict();

export function parseOutOfOrderBody(raw: unknown): Result<{ reason: string }, InvalidBody> {
  const shape = outOfOrderSchema.safeParse(raw);
  if (!shape.success) return err({ kind: 'InvalidBody', issues: shape.error.issues });
  return ok({ reason: shape.data.reason });
}
