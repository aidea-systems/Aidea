import type { AccountType } from '../tables/accounts.js';

/**
 * A bounded subset of the Croatian Kontni plan ("chart of accounts") for
 * seeding. Twelve entries: 4 top-level structural rollups (`isPostable: false`,
 * no parent) and 8 postable sub-accounts that hang off them. Covers all five
 * AccountType values and demonstrates the hierarchical structure without
 * committing to a full standard chart import — the JSON-based importer for
 * the complete plan lands in Session 1.3b.
 *
 * Account names are in Croatian per the actual Kontni plan; the inline
 * comments document the meaning in English. `parent` is the parent's `code`
 * (resolved to AccountId at seed time); `null` means top-level.
 */
export type KontniPlanEntry = {
  readonly code: string;
  readonly name: string;
  readonly accountType: AccountType;
  readonly isPostable: boolean;
  readonly parent: string | null;
};

export const KONTNI_PLAN_SKELETON: readonly KontniPlanEntry[] = [
  // Top-level structural rollups (postable=false; cannot be posted to directly).
  {
    code: '1',
    name: 'Kratkotrajna imovina',
    accountType: 'asset',
    isPostable: false,
    parent: null,
  }, // Current assets
  { code: '2', name: 'Obveze', accountType: 'liability', isPostable: false, parent: null }, // Liabilities
  { code: '4', name: 'Prihodi', accountType: 'revenue', isPostable: false, parent: null }, // Revenue
  { code: '6', name: 'Troškovi', accountType: 'expense', isPostable: false, parent: null }, // Expenses

  // Sub-accounts (postable=true; the actual posting targets).
  { code: '1000', name: 'Blagajna', accountType: 'asset', isPostable: true, parent: '1' }, // Cash on hand
  { code: '1020', name: 'Žiro račun', accountType: 'asset', isPostable: true, parent: '1' }, // Bank current account
  {
    code: '1200',
    name: 'Potraživanja od kupaca',
    accountType: 'asset',
    isPostable: true,
    parent: '1',
  }, // Receivables from customers
  {
    code: '2200',
    name: 'Obveze prema dobavljačima',
    accountType: 'liability',
    isPostable: true,
    parent: '2',
  }, // Payables to suppliers
  {
    code: '4100',
    name: 'Prihodi od prodaje',
    accountType: 'revenue',
    isPostable: true,
    parent: '4',
  }, // Sales revenue
  {
    code: '6100',
    name: 'Materijalni troškovi',
    accountType: 'expense',
    isPostable: true,
    parent: '6',
  }, // Material costs
  { code: '6200', name: 'Troškovi usluga', accountType: 'expense', isPostable: true, parent: '6' }, // Service costs
  { code: '6500', name: 'Plaće', accountType: 'expense', isPostable: true, parent: '6' }, // Wages
];
