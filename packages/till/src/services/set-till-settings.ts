import {
  type AccountId,
  type BusinessUnitId,
  type Result,
  err,
  getCurrentTenantContext,
  isOk,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { AccountSummary } from '@bi/financial-api';
import type { TillAccountRole, TillAccounts, TillSettings } from '../domain/till-settings.js';
import { writeTillSettings } from '../infrastructure/repositories/till-settings-repository.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';
import type { TillDeps } from './till-deps.js';

/**
 * The four accounts a sale needs are required. The two for cash
 * movements may be left out or given as `null`; either way they are
 * then not set afterwards, because this replaces the settings whole.
 */
export type SetTillSettingsInput = TillAccounts & {
  businessUnitId: BusinessUnitId;
  safeAccountId?: AccountId | null;
  paidOutAccountId?: AccountId | null;
};

type AccountType = AccountSummary['accountType'];

/**
 * The type of ledger account each role needs.
 *
 * This is not bookkeeping pedantry. The owner's overview counts as
 * revenue what is credited to `revenue` accounts and ignores every
 * other type, which is what keeps tax out of the takings
 * (docs/domain-model.md, "Revenue and expenses by tag"). A VAT account
 * of type `revenue` would silently show tax as revenue; a revenue
 * account of any other type would show no revenue at all.
 *
 * The same holds for cash movements. Cash paid out of a drawer is meant
 * to show as the venue's expense, so that account is an `expense`
 * account; cash moved to or from the safe is neither income nor cost,
 * so the safe is an `asset` account like the drawer it trades with
 * (ADR 0022, "Cash movements").
 */
export const TILL_ACCOUNT_TYPES: Readonly<Record<TillAccountRole, AccountType>> = {
  revenue: 'revenue',
  vat: 'liability',
  consumptionTax: 'liability',
  cardReceivables: 'asset',
  safe: 'asset',
  paidOut: 'expense',
};

/**
 * What can be wrong with one of the accounts. `role` says which.
 * `TillAccountNotFound` also covers an account of another legal entity
 * or another tenant.
 */
export type TillAccountError =
  | { kind: 'TillAccountNotFound'; role: TillAccountRole; accountId: AccountId }
  | { kind: 'TillAccountInactive'; role: TillAccountRole; accountId: AccountId }
  | { kind: 'TillAccountNotPostable'; role: TillAccountRole; accountId: AccountId }
  | {
      kind: 'TillAccountWrongType';
      role: TillAccountRole;
      accountId: AccountId;
      expected: AccountType;
      actual: AccountType;
    };

export type SetTillSettingsError = BusinessUnitGateError | TillAccountError;

/**
 * Set where a business unit's sales and cash movements go in the
 * ledger: the accounts of docs/modules/till.md, "TillSettings". Creates
 * the unit's settings or replaces the accounts of the settings that are
 * there; either way the four a sale needs are given, and the two for
 * cash movements are set to what is given or cleared.
 *
 * Each account must exist in the unit's legal entity, be active and
 * postable, and be of the type its role needs (`TILL_ACCOUNT_TYPES`).
 * These are checked here so that a bad choice is refused when it is
 * saved and not at the first sale; the ledger checks existence, activity
 * and postability again at every posting.
 *
 * The change decides where sales go from now on. Entries already posted
 * keep their accounts.
 */
export async function setTillSettings(
  db: Database,
  deps: Pick<TillDeps, 'businessUnits' | 'accounts'>,
  input: SetTillSettingsInput,
): Promise<Result<TillSettings, SetTillSettingsError>> {
  type Outcome = Result<TillSettings, SetTillSettingsError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();

    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, input.businessUnitId);
    if (!isOk(unit)) return err(unit.error);

    const safeAccountId = input.safeAccountId ?? null;
    const paidOutAccountId = input.paidOutAccountId ?? null;
    const chosen: Array<readonly [TillAccountRole, AccountId]> = [
      ['revenue', input.revenueAccountId],
      ['vat', input.vatAccountId],
      ['consumptionTax', input.consumptionTaxAccountId],
      ['cardReceivables', input.cardReceivablesAccountId],
    ];
    if (safeAccountId !== null) chosen.push(['safe', safeAccountId]);
    if (paidOutAccountId !== null) chosen.push(['paidOut', paidOutAccountId]);
    for (const [role, accountId] of chosen) {
      const account = await deps.accounts.findAccount(tx, accountId);
      if (account === null || account.legalEntityId !== unit.value.legalEntityId) {
        return err({ kind: 'TillAccountNotFound', role, accountId });
      }
      if (!account.isActive) {
        return err({ kind: 'TillAccountInactive', role, accountId });
      }
      if (!account.isPostable) {
        return err({ kind: 'TillAccountNotPostable', role, accountId });
      }
      const expected = TILL_ACCOUNT_TYPES[role];
      if (account.accountType !== expected) {
        return err({
          kind: 'TillAccountWrongType',
          role,
          accountId,
          expected,
          actual: account.accountType,
        });
      }
    }

    const settings = await writeTillSettings(tx, {
      tenantId: ctx.tenantId,
      businessUnitId: unit.value.id,
      legalEntityId: unit.value.legalEntityId,
      revenueAccountId: input.revenueAccountId,
      vatAccountId: input.vatAccountId,
      consumptionTaxAccountId: input.consumptionTaxAccountId,
      cardReceivablesAccountId: input.cardReceivablesAccountId,
      safeAccountId,
      paidOutAccountId,
    });
    return ok(settings);
  });
}
