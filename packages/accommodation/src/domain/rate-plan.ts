import { type BusinessUnitId, type Money, type RatePlanId, money } from '@bi/core';
import type { roomRatePlans } from '../infrastructure/db/tables/room-rate-plans.js';

/**
 * Longest allowed rate plan name. Paired with the DB CHECK
 * `room_rate_plans_name_check` in migration 0000 (ADR 0012).
 */
export const RATE_PLAN_NAME_MAX_LENGTH = 80;

/** Longest allowed "includes". Paired with `room_rate_plans_includes_check` in migration 0000. */
export const RATE_PLAN_INCLUDES_MAX_LENGTH = 200;

/**
 * How far a rate plan may move a price, in basis points of the room
 * type's: at most 90 % off, at most four times the price. Paired with
 * the DB CHECK `room_rate_plans_adjustment_check` in migration 0000.
 */
export const RATE_PLAN_ADJUSTMENT_BP_MIN = -9000;
export const RATE_PLAN_ADJUSTMENT_BP_MAX = 30000;

/**
 * Domain shape of a RatePlan row: a named way the price of a night
 * differs from the room type's. See docs/modules/accommodation.md.
 *
 * `adjustmentBp` is a signed whole number of basis points of the room
 * type's price: 1500 is 15 % more, -1000 is 10 % less. It is not a tax
 * rate and so not a `BasisPoints`, which cannot be negative.
 */
export type RatePlan = {
  readonly id: RatePlanId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly name: string;
  readonly includes: string | null;
  readonly adjustmentBp: number;
  readonly sortOrder: number;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** The fields `updateRatePlan` may change (ADR 0013). `includes` takes `null` to clear. */
export type UpdatableRatePlanFields = {
  name: string;
  includes: string | null;
  adjustmentBp: number;
  sortOrder: number;
  metadata: Record<string, unknown>;
};

export function rowToRatePlan(row: typeof roomRatePlans.$inferSelect): RatePlan {
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    name: row.name,
    includes: row.includes,
    adjustmentBp: row.adjustmentBp,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Is this a whole number of basis points a rate plan may adjust by? */
export function isValidAdjustmentBp(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value >= RATE_PLAN_ADJUSTMENT_BP_MIN &&
    value <= RATE_PLAN_ADJUSTMENT_BP_MAX
  );
}

/**
 * The price of one night under a rate plan (ADR 0024, decision 5): the
 * room type's price times (10000 + adjustment) / 10000, rounded to the
 * minor unit, half away from zero. `bigint` arithmetic throughout.
 *
 * `@bi/core` has no multiplication of `Money` by a fraction on purpose:
 * each such rule needs its own rounding and gets its own function. This
 * is that function for rate plans.
 *
 * Total for a price that is not negative and an adjustment in range;
 * anything else is a programming error and throws.
 */
export function nightlyRate(roomTypeRate: Money, adjustmentBp: number): Money {
  if (roomTypeRate.amount < 0n) {
    throw new Error('nightlyRate: a room type price is never negative');
  }
  if (!isValidAdjustmentBp(adjustmentBp)) {
    throw new Error(`nightlyRate: adjustment ${adjustmentBp} is out of range`);
  }
  // Both factors are positive, so half away from zero is half up.
  const scaled = roomTypeRate.amount * BigInt(10_000 + adjustmentBp);
  return money((scaled + 5_000n) / 10_000n, roomTypeRate.currency);
}
