import {
  type AccountId,
  type Currency,
  type LegalEntityId,
  type Result,
  err,
  getCurrentTenantContext,
  ok,
} from '@bi/core';
import { type Account, normalBalanceFor } from '../domain/account.js';
import type { Database } from '../infrastructure/db/client.js';
import type { AccountType } from '../infrastructure/db/tables/accounts.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import {
  findAccountById,
  insertAccount,
  isAccountCodeUniqueViolation,
} from '../infrastructure/repositories/account-repository.js';
import { findLegalEntityById } from '../infrastructure/repositories/legal-entity-repository.js';

/**
 * Input shape for single-Account creation. `parentId` absent = top-level
 * account (no parent). `currency` absent = multi-currency. `isPostable`
 * defaults to `true`.
 *
 * `normalBalance` is intentionally NOT in the input — it's derived from
 * `accountType` via `normalBalanceFor`. Sending it would let callers
 * decouple the two fields, which the cross-field DB CHECK forbids anyway;
 * the API surface enforces the same coupling at compile time.
 */
export type CreateAccountInput = {
  legalEntityId: LegalEntityId;
  code: string;
  name: string;
  parentId?: AccountId;
  accountType: AccountType;
  isPostable?: boolean;
  currency?: Currency;
  description?: string;
};

export type CreateAccountError =
  | { kind: 'LegalEntityNotFound'; legalEntityId: LegalEntityId }
  | { kind: 'ParentAccountNotFound'; parentId: AccountId }
  | {
      kind: 'ParentAccountInDifferentLegalEntity';
      parentId: AccountId;
      expected: LegalEntityId;
      actual: LegalEntityId;
    }
  | { kind: 'AccountCodeAlreadyExists'; legalEntityId: LegalEntityId; code: string };

/**
 * Sole sanctioned entry point for creating Accounts. Single-table insert;
 * no atomic-pair bootstrap (Accounts have no paired entity). The flow:
 *
 *   1. Verify the parent LegalEntity exists and is active. Inactive LE
 *      surfaces as `LegalEntityNotFound` for the same existence-leak
 *      reason as `createParty` (ADR 0010 spirit).
 *   2. If `parentId` is given, verify the parent Account exists and shares
 *      the same `legal_entity_id`. The DB composite FK
 *      `accounts_parent_fk` enforces same-LE at the schema layer; the
 *      application pre-check produces a meaningful error rather than
 *      surfacing the FK violation as an opaque infrastructure error.
 *      Inactive parents are accepted — accounts get deactivated for many
 *      reasons; the hierarchical structure persists.
 *   3. Derive `normalBalance` from `accountType` via `normalBalanceFor`.
 *      The DB CHECK `accounts_type_balance_coupling_check` is the
 *      schema-layer backstop for the same coupling.
 *   4. Insert the row. Translate the
 *      `accounts_legal_entity_code_unique` violation to
 *      `AccountCodeAlreadyExists`; rethrow anything else.
 *   5. Hydrate via `findAccountById` to return the domain Account.
 *
 * Tenant context required — see `getCurrentTenantContext`.
 */
export async function createAccount(
  db: Database,
  input: CreateAccountInput,
): Promise<Result<Account, CreateAccountError>> {
  try {
    type Outcome = Result<Account, CreateAccountError>;
    const result = await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const legalEntity = await findLegalEntityById(tx, input.legalEntityId);
      if (legalEntity === null || !legalEntity.isActive) {
        return err({ kind: 'LegalEntityNotFound', legalEntityId: input.legalEntityId });
      }

      let parentId: AccountId | null = null;
      if (input.parentId !== undefined) {
        const parent = await findAccountById(tx, input.parentId);
        if (parent === null) {
          return err({ kind: 'ParentAccountNotFound', parentId: input.parentId });
        }
        if (parent.legalEntityId !== input.legalEntityId) {
          return err({
            kind: 'ParentAccountInDifferentLegalEntity',
            parentId: input.parentId,
            expected: input.legalEntityId,
            actual: parent.legalEntityId,
          });
        }
        parentId = input.parentId;
      }

      const account = await insertAccount(tx, {
        tenantId: ctx.tenantId,
        legalEntityId: input.legalEntityId,
        code: input.code,
        name: input.name,
        parentId,
        accountType: input.accountType,
        normalBalance: normalBalanceFor(input.accountType),
        isPostable: input.isPostable ?? true,
        currency: input.currency ?? null,
        description: input.description ?? null,
      });

      return ok(account);
    });
    return result;
  } catch (e: unknown) {
    if (isAccountCodeUniqueViolation(e)) {
      return err({
        kind: 'AccountCodeAlreadyExists',
        legalEntityId: input.legalEntityId,
        code: input.code,
      });
    }
    throw e;
  }
}
