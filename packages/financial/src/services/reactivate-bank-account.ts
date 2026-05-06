import { type BankAccountId, type Result, err, ok } from '@bi/core';
import type { BankAccount } from '../domain/bank-account.js';
import {
  type LifecycleHistoryEntry,
  buildMetadataWithLifecycleEntry,
} from '../domain/lifecycle-history.js';
import type { Database } from '../infrastructure/db/client.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  findBankAccountById,
  reactivateBankAccountRow,
  replaceBankAccountMetadata,
} from '../infrastructure/repositories/bank-account-repository.js';

export type ReactivateBankAccountError = { kind: 'BankAccountNotFound'; id: BankAccountId };

/**
 * Reactivate a BankAccount per ADR 0013. Mirrors `reactivateAccount`.
 *
 * Idempotent: reactivating an already-active BankAccount is a no-op
 * for the `is_active` / `deactivated_at` columns. The `reason`
 * argument, when provided, is appended to `metadata.lifecycle_history`
 * regardless.
 *
 * The combination "already-active AND no reason supplied" is a true
 * no-op: no UPDATE is issued.
 */
export async function reactivateBankAccount(
  db: Database,
  id: BankAccountId,
  reason?: string,
): Promise<Result<BankAccount, ReactivateBankAccountError>> {
  type Outcome = Result<BankAccount, ReactivateBankAccountError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const bankAccount = await findBankAccountById(tx, id);
    if (bankAccount === null) {
      return err({ kind: 'BankAccountNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = !bankAccount.isActive;

    if (!stateChange && reasonValue === null) {
      return ok(bankAccount);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'reactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const newMetadata = buildMetadataWithLifecycleEntry(bankAccount.metadata, historyEntry);

    if (stateChange) {
      await reactivateBankAccountRow(tx, id, newMetadata);
    } else {
      await replaceBankAccountMetadata(tx, id, newMetadata);
    }

    const refreshed = await findBankAccountById(tx, id);
    if (refreshed === null) {
      throw new Error(`reactivateBankAccount: bank account ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
