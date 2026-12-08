import {
  type BusinessUnitId,
  type LifecycleHistoryEntry,
  type Result,
  type TillRegisterId,
  buildMetadataWithLifecycleEntry,
  err,
  isOk,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { TillRegister } from '../domain/till-register.js';
import {
  findTillRegisterById,
  writeTillRegisterLifecycle,
} from '../infrastructure/repositories/till-register-repository.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TillDeps } from './till-deps.js';

export type TillRegisterLifecycleError =
  | BusinessUnitGateError
  | { kind: 'TillRegisterNotFound'; id: TillRegisterId };

async function changeLifecycle(
  db: Database,
  deps: Pick<TillDeps, 'businessUnits'>,
  businessUnitId: BusinessUnitId,
  id: TillRegisterId,
  event: 'deactivate' | 'reactivate',
  reason: string | undefined,
): Promise<Result<TillRegister, TillRegisterLifecycleError>> {
  type Outcome = Result<TillRegister, TillRegisterLifecycleError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(unit)) return err(unit.error);

    const current = await findTillRegisterById(tx, businessUnitId, id);
    if (current === null) {
      return err({ kind: 'TillRegisterNotFound', id });
    }

    const target = event === 'reactivate';
    const reasonValue: string | null = reason ?? null;
    const stateChange = current.isActive !== target;
    if (!stateChange && reasonValue === null) {
      return ok(current);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event,
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const metadata = buildMetadataWithLifecycleEntry(current.metadata, historyEntry);
    await writeTillRegisterLifecycle(tx, id, stateChange ? target : null, metadata);

    const refreshed = await findTillRegisterById(tx, businessUnitId, id);
    if (refreshed === null) {
      throw new Error(`${event}TillRegister: register ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}

/**
 * Stop a business unit selling from a register, per ADR 0013.
 *
 * Idempotent: when the register is already inactive, nothing about its
 * state changes and the original `deactivated_at` is kept. A `reason`,
 * when given, is appended to `metadata.lifecycle_history` either way;
 * without one, a repeated call issues no UPDATE at all.
 *
 * Receipts issued from the register are unaffected, and its number
 * sequence continues where it stopped if it is reactivated.
 */
export async function deactivateTillRegister(
  db: Database,
  deps: Pick<TillDeps, 'businessUnits'>,
  businessUnitId: BusinessUnitId,
  id: TillRegisterId,
  reason?: string,
): Promise<Result<TillRegister, TillRegisterLifecycleError>> {
  return changeLifecycle(db, deps, businessUnitId, id, 'deactivate', reason);
}

/** Let a business unit sell from a deactivated register again. Mirrors `deactivateTillRegister`. */
export async function reactivateTillRegister(
  db: Database,
  deps: Pick<TillDeps, 'businessUnits'>,
  businessUnitId: BusinessUnitId,
  id: TillRegisterId,
  reason?: string,
): Promise<Result<TillRegister, TillRegisterLifecycleError>> {
  return changeLifecycle(db, deps, businessUnitId, id, 'reactivate', reason);
}
