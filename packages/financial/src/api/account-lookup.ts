import type { AccountLookup } from '@bi/financial-api';
import { findAccountById } from '../infrastructure/repositories/account-repository.js';

/**
 * The financial module's implementation of `AccountLookup` from
 * `@bi/financial-api`. The composition root hands this to modules that
 * let someone choose a ledger account; they never import it themselves.
 *
 * Runs on the caller's transaction, so RLS scopes it to the caller's
 * tenant: an account in another tenant is simply not found.
 */
export const accountLookup: AccountLookup = {
  async findAccount(tx, id) {
    const account = await findAccountById(tx, id);
    if (account === null) return null;
    return {
      id: account.id,
      legalEntityId: account.legalEntityId,
      code: account.code,
      name: account.name,
      accountType: account.accountType,
      isActive: account.isActive,
      isPostable: account.isPostable,
      currency: account.currency,
    };
  },
};
