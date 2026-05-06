import {
  type AccountId,
  type BankAccountId,
  type Currency,
  type LegalEntityId,
  type Result,
  err,
  ok,
} from '@bi/core';
import type { BankAccount, UpdatableBankAccountFields } from '../domain/bank-account.js';
import type { Database } from '../infrastructure/db/client.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import { findAccountById } from '../infrastructure/repositories/account-repository.js';
import {
  findBankAccountById,
  updateBankAccountFields,
} from '../infrastructure/repositories/bank-account-repository.js';

export type UpdateBankAccountError =
  | { kind: 'BankAccountNotFound'; id: BankAccountId }
  | { kind: 'CannotUpdateInactiveBankAccount'; id: BankAccountId }
  | { kind: 'LinkedAccountNotFound'; accountId: AccountId }
  | {
      kind: 'LinkedAccountInDifferentLegalEntity';
      accountId: AccountId;
      expected: LegalEntityId;
      actual: LegalEntityId;
    }
  | {
      kind: 'LinkedAccountCurrencyMismatch';
      accountId: AccountId;
      accountCurrency: Currency;
      bankAccountCurrency: Currency;
    }
  | { kind: 'LinkedAccountAlreadySet'; currentLinkedAccountId: AccountId };

/**
 * Apply a partial update to a BankAccount per ADR 0013.
 *
 * Only fields in `UpdatableBankAccountFields` are mutable. Notably:
 *   - `partyId` is create-only (transfers are a future
 *     `transferBankAccountOwnership` operation with audit semantics).
 *   - `iban`, `currency`, `openingBalance`, `legalEntityId` are
 *     create-only (each has cross-table or historical implications).
 *   - `linkedAccountId` IS mutable, but with constraints:
 *       * `null → set` is allowed (the routine "create-without-link →
 *         later-link" flow).
 *       * `set → null` is allowed (unlinking).
 *       * `set → different non-null` is rejected with
 *         `LinkedAccountAlreadySet`. True rebinds go through a future
 *         `relinkBankAccount` operation that gets to add audit
 *         semantics once Phase 2 posting history exists.
 *
 * jsonb fields replace wholesale, not merge — see ADR 0013. An empty
 * `fields` object is a no-op that returns the current state.
 */
export async function updateBankAccount(
  db: Database,
  id: BankAccountId,
  fields: Partial<UpdatableBankAccountFields>,
): Promise<Result<BankAccount, UpdateBankAccountError>> {
  type Outcome = Result<BankAccount, UpdateBankAccountError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const bankAccount = await findBankAccountById(tx, id);
    if (bankAccount === null) {
      return err({ kind: 'BankAccountNotFound', id });
    }
    if (!bankAccount.isActive) {
      return err({ kind: 'CannotUpdateInactiveBankAccount', id });
    }

    if ('linkedAccountId' in fields) {
      const next = fields.linkedAccountId ?? null;
      const current = bankAccount.linkedAccountId;
      if (next !== null && current !== null && current !== next) {
        return err({ kind: 'LinkedAccountAlreadySet', currentLinkedAccountId: current });
      }
      // null→set transition: validate the new account's existence,
      // same-LE membership, and currency coupling. The set→same and
      // set→null transitions skip validation (set→same is a no-op;
      // set→null doesn't introduce a new constraint).
      if (next !== null && current === null) {
        const linked = await findAccountById(tx, next);
        if (linked === null) {
          return err({ kind: 'LinkedAccountNotFound', accountId: next });
        }
        if (linked.legalEntityId !== bankAccount.legalEntityId) {
          return err({
            kind: 'LinkedAccountInDifferentLegalEntity',
            accountId: next,
            expected: bankAccount.legalEntityId,
            actual: linked.legalEntityId,
          });
        }
        if (linked.currency !== null && linked.currency !== bankAccount.currency) {
          return err({
            kind: 'LinkedAccountCurrencyMismatch',
            accountId: next,
            accountCurrency: linked.currency,
            bankAccountCurrency: bankAccount.currency,
          });
        }
      }
    }

    await updateBankAccountFields(tx, id, fields);

    const refreshed = await findBankAccountById(tx, id);
    if (refreshed === null) {
      throw new Error(`updateBankAccount: bank account ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
