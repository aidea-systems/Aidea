import {
  type BusinessUnitId,
  type RatePlanId,
  type Result,
  err,
  getCurrentTenantContext,
  isOk,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type RatePlan,
  type UpdatableRatePlanFields,
  isValidAdjustmentBp,
} from '../domain/rate-plan.js';
import {
  findRatePlanById,
  insertRatePlan,
  isRatePlanNameUniqueViolation,
  updateRatePlanFields,
  writeRatePlanLifecycle,
} from '../infrastructure/repositories/rate-plan-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import { planLifecycleChange } from './lifecycle.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/**
 * The services for a venue's rate plans (docs/modules/accommodation.md,
 * "RatePlan"). Scoped to an active business unit of the caller's
 * tenant. Strings must arrive trimmed and within their limits.
 *
 * A change to a plan, or its deactivation, touches no reservation:
 * each keeps the price worked out when it was made.
 */

/** `adjustmentBp` defaults to 0: the room type's own price. */
export type CreateRatePlanInput = {
  businessUnitId: BusinessUnitId;
  name: string;
  includes?: string | null;
  adjustmentBp?: number;
  sortOrder?: number;
  metadata?: Record<string, unknown>;
};

export type CreateRatePlanError =
  | BusinessUnitGateError
  | { kind: 'InvalidAdjustment'; adjustmentBp: number }
  | { kind: 'RatePlanNameAlreadyExists'; name: string };

export async function createRatePlan(
  db: Database,
  deps: Pick<AccommodationDeps, 'businessUnits'>,
  input: CreateRatePlanInput,
): Promise<Result<RatePlan, CreateRatePlanError>> {
  const adjustmentBp = input.adjustmentBp ?? 0;
  if (!isValidAdjustmentBp(adjustmentBp)) return err({ kind: 'InvalidAdjustment', adjustmentBp });
  try {
    type Outcome = Result<RatePlan, CreateRatePlanError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();
      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, input.businessUnitId);
      if (!isOk(unit)) return err(unit.error);
      return ok(
        await insertRatePlan(tx, {
          tenantId: ctx.tenantId,
          businessUnitId: unit.value.id,
          name: input.name,
          includes: input.includes ?? null,
          adjustmentBp,
          sortOrder: input.sortOrder ?? 0,
          metadata: input.metadata ?? {},
        }),
      );
    });
  } catch (e: unknown) {
    if (isRatePlanNameUniqueViolation(e)) {
      return err({ kind: 'RatePlanNameAlreadyExists', name: input.name });
    }
    throw e;
  }
}

export type UpdateRatePlanError =
  | BusinessUnitGateError
  | { kind: 'RatePlanNotFound'; id: RatePlanId }
  | { kind: 'CannotUpdateInactiveRatePlan'; id: RatePlanId }
  | { kind: 'InvalidAdjustment'; adjustmentBp: number }
  | { kind: 'RatePlanNameAlreadyExists'; name: string };

export async function updateRatePlan(
  db: Database,
  deps: Pick<AccommodationDeps, 'businessUnits'>,
  businessUnitId: BusinessUnitId,
  id: RatePlanId,
  fields: Partial<UpdatableRatePlanFields>,
): Promise<Result<RatePlan, UpdateRatePlanError>> {
  if (fields.adjustmentBp !== undefined && !isValidAdjustmentBp(fields.adjustmentBp)) {
    return err({ kind: 'InvalidAdjustment', adjustmentBp: fields.adjustmentBp });
  }
  try {
    type Outcome = Result<RatePlan, UpdateRatePlanError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
      if (!isOk(unit)) return err(unit.error);

      const plan = await findRatePlanById(tx, businessUnitId, id);
      if (plan === null) return err({ kind: 'RatePlanNotFound', id });
      if (!plan.isActive) return err({ kind: 'CannotUpdateInactiveRatePlan', id });

      await updateRatePlanFields(tx, id, fields);
      const refreshed = await findRatePlanById(tx, businessUnitId, id);
      if (refreshed === null) throw new Error(`updateRatePlan: ${id} disappeared mid-transaction`);
      return ok(refreshed);
    });
  } catch (e: unknown) {
    if (isRatePlanNameUniqueViolation(e) && fields.name !== undefined) {
      return err({ kind: 'RatePlanNameAlreadyExists', name: fields.name });
    }
    throw e;
  }
}

export type RatePlanLifecycleError =
  | BusinessUnitGateError
  | { kind: 'RatePlanNotFound'; id: RatePlanId };

async function changeRatePlanLifecycle(
  db: Database,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
  id: RatePlanId,
  event: 'deactivate' | 'reactivate',
  reason: string | undefined,
): Promise<Result<RatePlan, RatePlanLifecycleError>> {
  type Outcome = Result<RatePlan, RatePlanLifecycleError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(unit)) return err(unit.error);

    const current = await findRatePlanById(tx, businessUnitId, id);
    if (current === null) return err({ kind: 'RatePlanNotFound', id });

    const plan = planLifecycleChange(current, event, reason, deps.clock());
    if (plan === null) return ok(current);
    await writeRatePlanLifecycle(tx, id, plan.isActive, plan.metadata);

    const refreshed = await findRatePlanById(tx, businessUnitId, id);
    if (refreshed === null) throw new Error(`rate plan ${id} disappeared mid-transaction`);
    return ok(refreshed);
  });
}

/** Deactivate a rate plan: no new reservation can be made under it. Idempotent (ADR 0013). */
export function deactivateRatePlan(
  db: Database,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
  id: RatePlanId,
  reason?: string,
): Promise<Result<RatePlan, RatePlanLifecycleError>> {
  return changeRatePlanLifecycle(db, deps, businessUnitId, id, 'deactivate', reason);
}

/** Reactivate a rate plan. Idempotent (ADR 0013). */
export function reactivateRatePlan(
  db: Database,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
  id: RatePlanId,
  reason?: string,
): Promise<Result<RatePlan, RatePlanLifecycleError>> {
  return changeRatePlanLifecycle(db, deps, businessUnitId, id, 'reactivate', reason);
}
