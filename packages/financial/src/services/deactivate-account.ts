import { type AccountId, type Result, err, ok } from '@bi/core';
import type { Account } from '../domain/account.js';
import {
  type LifecycleHistoryEntry,
  buildMetadataWithLifecycleEntry,
} from '../domain/lifecycle-history.js';
import type { Database } from '../infrastructure/db/client.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  deactivateAccountRow,
  findAccountById,
  replaceAccountMetadata,
} from '../infrastructure/repositories/account-repository.js';

export type DeactivateAccountError = { kind: 'AccountNotFound'; id: AccountId };

/**
 * Deactivate an Account per ADR 0013.
 *
 * Idempotent: deactivating an already-inactive Account is a no-op for
 * the `is_active` / `deactivated_at` columns; the original
 * `deactivated_at` is preserved. The `reason` argument, when provided,
 * is appended to `metadata.lifecycle_history` regardless of state-change
 * — the *attempt* is auditable even when the state didn't move.
 *
 * The combination "already-inactive AND no reason supplied" is a true
 * no-op: no UPDATE is issued, `updated_at` is preserved.
 *
 * Deactivation does NOT cascade to children. Each account's lifecycle
 * is independent; deactivating a parent does not auto-deactivate its
 * descendants. A future `deactivateAccountTree` operation handles the
 * cascading case if a real consumer needs it (backlog).
 */
export async function deactivateAccount(
  db: Database,
  id: AccountId,
  reason?: string,
): Promise<Result<Account, DeactivateAccountError>> {
  type Outcome = Result<Account, DeactivateAccountError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const account = await findAccountById(tx, id);
    if (account === null) {
      return err({ kind: 'AccountNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = account.isActive;

    if (!stateChange && reasonValue === null) {
      return ok(account);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'deactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const newMetadata = buildMetadataWithLifecycleEntry(account.metadata, historyEntry);

    if (stateChange) {
      await deactivateAccountRow(tx, id, newMetadata);
    } else {
      await replaceAccountMetadata(tx, id, newMetadata);
    }

    const refreshed = await findAccountById(tx, id);
    if (refreshed === null) {
      throw new Error(`deactivateAccount: account ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
