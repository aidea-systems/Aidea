import {
  type AccountId,
  type BusinessPremisesId,
  type CashRegisterCode,
  type Currency,
  type Result,
  err,
  getCurrentTenantContext,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { CashRegister } from '../domain/cash-register.js';
import { findAccountById } from '../infrastructure/repositories/account-repository.js';
import { findBusinessPremisesById } from '../infrastructure/repositories/business-premises-repository.js';
import {
  insertCashRegister,
  isCashRegisterCodeUniqueViolation,
} from '../infrastructure/repositories/cash-register-repository.js';

/**
 * There is no `legalEntityId`: a register's legal entity is its
 * premises' legal entity, so it is taken from there and cannot
 * disagree. `name` must already be trimmed. `metadata` defaults to
 * `{}`; `linkedAccountId` to none.
 */
export type CreateCashRegisterInput = {
  businessPremisesId: BusinessPremisesId;
  code: CashRegisterCode;
  name: string;
  currency: Currency;
  linkedAccountId?: AccountId;
  metadata?: Record<string, unknown>;
};

/**
 * `LinkedAccountNotFound` also covers an account that exists but
 * belongs to another legal entity.
 */
export type CreateCashRegisterError =
  | { kind: 'BusinessPremisesNotFound'; businessPremisesId: BusinessPremisesId }
  | { kind: 'BusinessPremisesInactive'; businessPremisesId: BusinessPremisesId }
  | { kind: 'LinkedAccountNotFound'; accountId: AccountId }
  | {
      kind: 'LinkedAccountCurrencyMismatch';
      accountId: AccountId;
      accountCurrency: Currency;
      cashRegisterCurrency: Currency;
    }
  | {
      kind: 'CashRegisterCodeAlreadyExists';
      businessPremisesId: BusinessPremisesId;
      code: CashRegisterCode;
    };

/**
 * Sole sanctioned entry point for creating cash registers. See
 * docs/domain-model.md "CashRegister".
 *
 *   1. The premises must exist in the caller's tenant (RLS) and be
 *      active. No register is added to a closed premises.
 *   2. If `linkedAccountId` is given: the account exists in the
 *      premises' legal entity and, if it is pinned to a currency, that
 *      is the register's currency. The same rule as for a bank account.
 *   3. Insert. A code already used in that premises (counting
 *      deactivated registers) becomes `CashRegisterCodeAlreadyExists`.
 */
export async function createCashRegister(
  db: Database,
  input: CreateCashRegisterInput,
): Promise<Result<CashRegister, CreateCashRegisterError>> {
  try {
    type Outcome = Result<CashRegister, CreateCashRegisterError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const premises = await findBusinessPremisesById(tx, input.businessPremisesId);
      if (premises === null) {
        return err({
          kind: 'BusinessPremisesNotFound',
          businessPremisesId: input.businessPremisesId,
        });
      }
      if (!premises.isActive) {
        return err({
          kind: 'BusinessPremisesInactive',
          businessPremisesId: input.businessPremisesId,
        });
      }

      if (input.linkedAccountId !== undefined) {
        const linked = await findAccountById(tx, input.linkedAccountId);
        if (linked === null || linked.legalEntityId !== premises.legalEntityId) {
          return err({ kind: 'LinkedAccountNotFound', accountId: input.linkedAccountId });
        }
        if (linked.currency !== null && linked.currency !== input.currency) {
          return err({
            kind: 'LinkedAccountCurrencyMismatch',
            accountId: input.linkedAccountId,
            accountCurrency: linked.currency,
            cashRegisterCurrency: input.currency,
          });
        }
      }

      const register = await insertCashRegister(tx, {
        tenantId: ctx.tenantId,
        legalEntityId: premises.legalEntityId,
        businessPremisesId: input.businessPremisesId,
        code: input.code,
        name: input.name,
        currency: input.currency,
        linkedAccountId: input.linkedAccountId ?? null,
        metadata: input.metadata ?? {},
      });
      return ok(register);
    });
  } catch (e: unknown) {
    if (isCashRegisterCodeUniqueViolation(e)) {
      return err({
        kind: 'CashRegisterCodeAlreadyExists',
        businessPremisesId: input.businessPremisesId,
        code: input.code,
      });
    }
    throw e;
  }
}
