import { type AccountId, type CashRegisterId, type Currency, type Result, err, ok } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { CashRegister, UpdatableCashRegisterFields } from '../domain/cash-register.js';
import { findAccountById } from '../infrastructure/repositories/account-repository.js';
import {
  findCashRegisterById,
  updateCashRegisterFields,
} from '../infrastructure/repositories/cash-register-repository.js';

/**
 * `LinkedAccountNotFound` also covers an account that exists but
 * belongs to another legal entity.
 */
export type UpdateCashRegisterError =
  | { kind: 'CashRegisterNotFound'; id: CashRegisterId }
  | { kind: 'CannotUpdateInactiveCashRegister'; id: CashRegisterId }
  | { kind: 'LinkedAccountNotFound'; accountId: AccountId }
  | {
      kind: 'LinkedAccountCurrencyMismatch';
      accountId: AccountId;
      accountCurrency: Currency;
      cashRegisterCurrency: Currency;
    };

/**
 * Apply a partial update to a cash register per ADR 0013.
 *
 * `name`, `linkedAccountId` and `metadata` can change. `code`,
 * `businessPremisesId`, `legalEntityId` and `currency` cannot: they are
 * not in `UpdatableCashRegisterFields`. A register moved to another
 * premises is a new register.
 *
 * `linkedAccountId` may be set, changed or cleared (`null`). A new
 * account is checked like at creation: it exists in the register's
 * legal entity, and matches the register's currency if it is pinned to
 * one. Changing it affects postings from then on; legs already posted
 * keep their account.
 *
 * An inactive register is rejected; reactivate it first. An empty
 * `fields` object is a no-op that returns the current state.
 */
export async function updateCashRegister(
  db: Database,
  id: CashRegisterId,
  fields: Partial<UpdatableCashRegisterFields>,
): Promise<Result<CashRegister, UpdateCashRegisterError>> {
  type Outcome = Result<CashRegister, UpdateCashRegisterError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const register = await findCashRegisterById(tx, id);
    if (register === null) {
      return err({ kind: 'CashRegisterNotFound', id });
    }
    if (!register.isActive) {
      return err({ kind: 'CannotUpdateInactiveCashRegister', id });
    }

    if (fields.linkedAccountId !== undefined && fields.linkedAccountId !== null) {
      const linked = await findAccountById(tx, fields.linkedAccountId);
      if (linked === null || linked.legalEntityId !== register.legalEntityId) {
        return err({ kind: 'LinkedAccountNotFound', accountId: fields.linkedAccountId });
      }
      if (linked.currency !== null && linked.currency !== register.currency) {
        return err({
          kind: 'LinkedAccountCurrencyMismatch',
          accountId: fields.linkedAccountId,
          accountCurrency: linked.currency,
          cashRegisterCurrency: register.currency,
        });
      }
    }

    await updateCashRegisterFields(tx, id, fields);

    const refreshed = await findCashRegisterById(tx, id);
    if (refreshed === null) {
      throw new Error(`updateCashRegister: cash register ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
