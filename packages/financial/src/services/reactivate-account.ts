import { type AccountId, type Result, err, ok } from '@bi/core';
import type { Account } from '../domain/account.js';
import {
  type LifecycleHistoryEntry,
  buildMetadataWithLifecycleEntry,
} from '../domain/lifecycle-history.js';
import type { Database } from '../infrastructure/db/client.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  findAccountById,
  reactivateAccountRow,
  replaceAccountMetadata,
} from '../infrastructure/repositories/account-repository.js';

export type ReactivateAccountError = { kind: 'AccountNotFound'; id: AccountId };

/**
 * Reactivate an Account per ADR 0013. Symmetric to deactivateAccount:
 *
 * - Idempotent on already-active Accounts (no-op state change).
 * - `reason` argument, when provided, is appended to
 *   `metadata.lifecycle_history` regardless of state-change.
 * - Already-active AND no reason → true no-op (no UPDATE issued,
 *   `updated_at` preserved).
 *
 * On state-change, `deactivated_at` is cleared back to NULL. The
 * lifecycle_history array preserves the audit trail.
 */
export async function reactivateAccount(
  db: Database,
  id: AccountId,
  reason?: string,
): Promise<Result<Account, ReactivateAccountError>> {
  type Outcome = Result<Account, ReactivateAccountError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const account = await findAccountById(tx, id);
    if (account === null) {
      return err({ kind: 'AccountNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = !account.isActive;

    if (!stateChange && reasonValue === null) {
      return ok(account);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'reactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const newMetadata = buildMetadataWithLifecycleEntry(account.metadata, historyEntry);

    if (stateChange) {
      await reactivateAccountRow(tx, id, newMetadata);
    } else {
      await replaceAccountMetadata(tx, id, newMetadata);
    }

    const refreshed = await findAccountById(tx, id);
    if (refreshed === null) {
      throw new Error(`reactivateAccount: account ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
