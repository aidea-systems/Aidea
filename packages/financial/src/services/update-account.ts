import { type AccountId, type Result, err, ok } from '@bi/core';
import type { Account, UpdatableAccountFields } from '../domain/account.js';
import type { Database } from '../infrastructure/db/client.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  findAccountById,
  updateAccountFields,
} from '../infrastructure/repositories/account-repository.js';

export type UpdateAccountError =
  | { kind: 'AccountNotFound'; id: AccountId }
  | { kind: 'CannotUpdateInactiveAccount'; id: AccountId };

/**
 * Apply a partial update to an Account per ADR 0013.
 *
 * Only fields in `UpdatableAccountFields` are mutable; the type system
 * rejects attempts to update `id`, `tenantId`, `legalEntityId`, `code`,
 * `parentId`, `accountType`, `normalBalance`, `isPostable`, `currency`,
 * `isActive`, `deactivatedAt`, `createdAt`, or `updatedAt` at the call
 * site. Inactive Accounts are forbidden — to correct an inactive Account,
 * reactivate it first, apply the update, then deactivate again. This
 * sequence is the sanctioned workaround and is documented on
 * `CannotUpdateInactiveAccount`.
 *
 * jsonb fields replace wholesale, not merge — see ADR 0013. An empty
 * `fields` object is a no-op that returns the current Account state
 * unchanged (idempotent).
 *
 * Accounts have no "self" notion (unlike Party's self-Party); there is
 * no equivalent of `CannotUpdateSelfParty`.
 */
export async function updateAccount(
  db: Database,
  id: AccountId,
  fields: Partial<UpdatableAccountFields>,
): Promise<Result<Account, UpdateAccountError>> {
  type Outcome = Result<Account, UpdateAccountError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const account = await findAccountById(tx, id);
    if (account === null) {
      return err({ kind: 'AccountNotFound', id });
    }
    if (!account.isActive) {
      return err({ kind: 'CannotUpdateInactiveAccount', id });
    }

    await updateAccountFields(tx, id, fields);

    const refreshed = await findAccountById(tx, id);
    if (refreshed === null) {
      throw new Error(`updateAccount: account ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
