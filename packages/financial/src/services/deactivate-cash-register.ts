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
  deactivateCashRegisterRow,
  findCashRegisterById,
  replaceCashRegisterMetadata,
} from '../infrastructure/repositories/cash-register-repository.js';

export type DeactivateCashRegisterError = { kind: 'CashRegisterNotFound'; id: CashRegisterId };

/**
 * Deactivate a cash register per ADR 0013.
 *
 * Idempotent: deactivating an already-inactive one leaves `is_active`
 * and the original `deactivated_at` untouched. A `reason`, when given,
 * is appended to `metadata.lifecycle_history` either way, so the
 * attempt is on record even when the state did not move. Already
 * inactive and no reason is a true no-op: no UPDATE is issued.
 *
 * A deactivated register can still be named on a ledger leg: a
 * shortage found after a till was closed is still booked against it.
 * What deactivation means for selling is the till's rule.
 */
export async function deactivateCashRegister(
  db: Database,
  id: CashRegisterId,
  reason?: string,
): Promise<Result<CashRegister, DeactivateCashRegisterError>> {
  type Outcome = Result<CashRegister, DeactivateCashRegisterError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const register = await findCashRegisterById(tx, id);
    if (register === null) {
      return err({ kind: 'CashRegisterNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = register.isActive;

    if (!stateChange && reasonValue === null) {
      return ok(register);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'deactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const newMetadata = buildMetadataWithLifecycleEntry(register.metadata, historyEntry);

    if (stateChange) {
      await deactivateCashRegisterRow(tx, id, newMetadata);
    } else {
      await replaceCashRegisterMetadata(tx, id, newMetadata);
    }

    const refreshed = await findCashRegisterById(tx, id);
    if (refreshed === null) {
      throw new Error(`deactivateCashRegister: cash register ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
