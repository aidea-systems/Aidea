import { type BankAccountId, type Result, err, ok } from '@bi/core';
import type { BankAccount } from '../domain/bank-account.js';
import {
  type LifecycleHistoryEntry,
  buildMetadataWithLifecycleEntry,
} from '../domain/lifecycle-history.js';
import type { Database } from '../infrastructure/db/client.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  deactivateBankAccountRow,
  findBankAccountById,
  replaceBankAccountMetadata,
} from '../infrastructure/repositories/bank-account-repository.js';

export type DeactivateBankAccountError = { kind: 'BankAccountNotFound'; id: BankAccountId };

/**
 * Deactivate a BankAccount per ADR 0013. Mirrors `deactivateAccount`
 * exactly — no entity-specific 409 cases (no equivalent of Party's
 * self-Party rejection).
 *
 * Idempotent: deactivating an already-inactive BankAccount is a no-op
 * for the `is_active` / `deactivated_at` columns; the original
 * `deactivated_at` is preserved. The `reason` argument, when provided,
 * is appended to `metadata.lifecycle_history` regardless of state
 * change — the *attempt* is auditable even when the state didn't move.
 *
 * The combination "already-inactive AND no reason supplied" is a true
 * no-op: no UPDATE is issued.
 */
export async function deactivateBankAccount(
  db: Database,
  id: BankAccountId,
  reason?: string,
): Promise<Result<BankAccount, DeactivateBankAccountError>> {
  type Outcome = Result<BankAccount, DeactivateBankAccountError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const bankAccount = await findBankAccountById(tx, id);
    if (bankAccount === null) {
      return err({ kind: 'BankAccountNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = bankAccount.isActive;

    if (!stateChange && reasonValue === null) {
      return ok(bankAccount);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'deactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const newMetadata = buildMetadataWithLifecycleEntry(bankAccount.metadata, historyEntry);

    if (stateChange) {
      await deactivateBankAccountRow(tx, id, newMetadata);
    } else {
      await replaceBankAccountMetadata(tx, id, newMetadata);
    }

    const refreshed = await findBankAccountById(tx, id);
    if (refreshed === null) {
      throw new Error(`deactivateBankAccount: bank account ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
