import type { AccountId, Currency, LegalEntityId } from '@bi/core';
import type { AccountType, NormalBalance } from '../infrastructure/db/tables/accounts.js';

/**
 * Domain shape of an Account row, with closed-enum text columns parsed
 * into typed values and the brand applied to the IDs. The repository's
 * row→domain mapper is the only construction site outside this file's
 * tests; downstream code receives `Account` and trusts the typed values
 * (per CLAUDE.md "Validation happens at the boundary").
 *
 * `parentId` is `AccountId | null` (top-level vs child). `currency` is
 * `Currency | null` (multi-currency vs currency-pinned). `description`
 * is `string | null`.
 *
 * `normalBalance` is part of the schema redundancy — the application
 * derives it from `accountType` via `normalBalanceFor` before insert,
 * and the DB CHECK enforces the same coupling at the schema layer
 * (`accounts_type_balance_coupling_check` in migration 0007). Reads
 * surface the stored value as-is; clients should treat `accountType`
 * and `normalBalance` as logically locked together rather than
 * independent fields.
 */
export type Account = {
  readonly id: AccountId;
  readonly tenantId: string;
  readonly legalEntityId: LegalEntityId;
  readonly code: string;
  readonly name: string;
  readonly parentId: AccountId | null;
  readonly accountType: AccountType;
  readonly normalBalance: NormalBalance;
  readonly isPostable: boolean;
  readonly currency: Currency | null;
  readonly description: string | null;
  readonly metadata: Record<string, unknown>;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * The exact set of fields `updateAccount` may mutate, per ADR 0013.
 * Notably narrow — every absence is intentional:
 *
 * - `id`, `tenantId`, `legalEntityId`, `createdAt`, `updatedAt`, `isActive`,
 *   `deactivatedAt` are structural / lifecycle / audit fields and never
 *   user-mutable via this operation. Lifecycle is owned by
 *   `deactivateAccount` / `reactivateAccount`.
 * - `code` is the natural key on `(legal_entity_id, code)` and would
 *   break references in postings if changed mid-life. A future
 *   `renameAccount` operation handles code changes with their own audit
 *   semantics. See backlog.
 * - `parentId` is the tree structure; reparenting an account has
 *   cascading implications for descendants and warrants a dedicated
 *   `reparentAccount` operation. See backlog.
 * - `accountType` and `normalBalance` are coupled at the schema layer
 *   (`accounts_type_balance_coupling_check`); changing either would
 *   invalidate historical postings and the cross-field invariant. A
 *   future operation handles the rare reclassification case with
 *   posting-aware logic. See backlog.
 * - `isPostable` changing mid-life would conflict with historical
 *   posting validity; the rules need careful design once postings
 *   exist. See backlog.
 * - `currency` (multi vs pinned) changing would break the eventual
 *   TransactionLeg currency-pinning constraints. See backlog
 *   (`changeAccountCurrency`).
 *
 * jsonb fields (`metadata`) replace wholesale on update, not merged —
 * see ADR 0013.
 */
export type UpdatableAccountFields = {
  name: string;
  description: string | null;
  metadata: Record<string, unknown>;
};

const ACCOUNT_TYPES: readonly AccountType[] = [
  'asset',
  'liability',
  'equity',
  'revenue',
  'expense',
];

const NORMAL_BALANCES: readonly NormalBalance[] = ['debit', 'credit'];

/**
 * Closed-enum parser for the `account_type` column. Used by the row→domain
 * mapper. Failure throws — by ADR 0014, closed-enum violations from the DB
 * are programmer errors (the CHECK should have caught them).
 */
export function parseAccountType(raw: unknown): AccountType {
  if (typeof raw !== 'string' || !ACCOUNT_TYPES.includes(raw as AccountType)) {
    throw new Error(
      `Account.account_type: expected one of ${ACCOUNT_TYPES.join('|')}, got ${JSON.stringify(raw)}`,
    );
  }
  return raw as AccountType;
}

/**
 * Closed-enum parser for the `normal_balance` column. Used by the
 * row→domain mapper. Failure throws — see `parseAccountType`.
 */
export function parseNormalBalance(raw: unknown): NormalBalance {
  if (typeof raw !== 'string' || !NORMAL_BALANCES.includes(raw as NormalBalance)) {
    throw new Error(
      `Account.normal_balance: expected one of ${NORMAL_BALANCES.join('|')}, got ${JSON.stringify(raw)}`,
    );
  }
  return raw as NormalBalance;
}

/**
 * Single source of truth for the `account_type` → `normal_balance` coupling
 * at the application layer. The DB CHECK
 * `accounts_type_balance_coupling_check` (migration 0007) enforces the same
 * partition at the schema layer; both must agree.
 *
 * Asset and expense accounts are debit-normal; liability, equity, and
 * revenue accounts are credit-normal. This is fundamental to double-entry
 * accounting and stable across the five canonical categories.
 *
 * Used by `createAccount` to derive `normalBalance` from input rather than
 * accepting it from callers — which is why `CreateAccountInput` does not
 * carry a `normalBalance` field.
 *
 * The exhaustive switch will produce a TS compile error if a future
 * `AccountType` value is added without updating this function (the
 * `never` arm forces all cases to be handled).
 */
export function normalBalanceFor(accountType: AccountType): NormalBalance {
  switch (accountType) {
    case 'asset':
    case 'expense':
      return 'debit';
    case 'liability':
    case 'equity':
    case 'revenue':
      return 'credit';
    default: {
      const exhaustive: never = accountType;
      throw new Error(`normalBalanceFor: unhandled accountType ${String(exhaustive)}`);
    }
  }
}
