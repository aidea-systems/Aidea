import type { AccountId, Currency, LegalEntityId } from '@bi/core';
import type { TenantTx } from '@bi/db';

/**
 * What another module is allowed to know about a ledger account: enough
 * to decide whether it may be chosen as the place something is posted
 * to. `currency` is the currency the account is pinned to, or `null`
 * when it accepts any.
 *
 * `accountType` matters to a module that posts sales: the owner's
 * overview counts as revenue what is credited to `revenue` accounts and
 * nothing else, so tax credited to a revenue account would be shown as
 * takings.
 */
export type AccountSummary = {
  readonly id: AccountId;
  readonly legalEntityId: LegalEntityId;
  readonly code: string;
  readonly name: string;
  readonly accountType: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
  readonly isActive: boolean;
  readonly isPostable: boolean;
  readonly currency: Currency | null;
};

/**
 * Read access to ledger accounts for other modules.
 *
 * A module that lets someone choose where its postings go (the till's
 * settings) uses this to check the choice when it is made: the account
 * exists, belongs to the right legal entity, is active and postable.
 * The ledger checks all of that again at every posting; this is only so
 * that a bad choice is refused when it is saved and not at the first
 * sale.
 *
 * The implementation lives in `@bi/financial` and is supplied by the
 * composition root.
 */
export type AccountLookup = {
  /**
   * The account with this id, or `null` when there is none visible to
   * `tx`'s tenant. Inactive accounts are returned with `isActive: false`.
   */
  findAccount(tx: TenantTx, id: AccountId): Promise<AccountSummary | null>;
};
