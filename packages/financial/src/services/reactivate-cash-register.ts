import {
  type CashRegisterId,
  type LifecycleHistoryEntry,
  type Result,
  buildMetadataWithLifecycleEntry,
  err,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { CashRegister } from '../domain/cash-register.js';
import {
  findCashRegisterById,
  reactivateCashRegisterRow,
  replaceCashRegisterMetadata,
} from '../infrastructure/repositories/cash-register-repository.js';

export type ReactivateCashRegisterError = { kind: 'CashRegisterNotFound'; id: CashRegisterId };

/**
 * Reactivate a cash register per ADR 0013. The mirror of
 * `deactivateCashRegister`, with the same idempotency: reactivating an
 * active one changes no state; a `reason` is recorded in
 * `metadata.lifecycle_history` either way; active and no reason is a
 * true no-op.
 *
 * The code cannot collide on the way back: the unique index counts
 * deactivated rows, so nothing could take it meanwhile.
 */
export async function reactivateCashRegister(
  db: Database,
  id: CashRegisterId,
  reason?: string,
): Promise<Result<CashRegister, ReactivateCashRegisterError>> {
  type Outcome = Result<CashRegister, ReactivateCashRegisterError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const register = await findCashRegisterById(tx, id);
    if (register === null) {
      return err({ kind: 'CashRegisterNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = !register.isActive;

    if (!stateChange && reasonValue === null) {
      return ok(register);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'reactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const newMetadata = buildMetadataWithLifecycleEntry(register.metadata, historyEntry);

    if (stateChange) {
      await reactivateCashRegisterRow(tx, id, newMetadata);
    } else {
      await replaceCashRegisterMetadata(tx, id, newMetadata);
    }

    const refreshed = await findCashRegisterById(tx, id);
    if (refreshed === null) {
      throw new Error(`reactivateCashRegister: cash register ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
