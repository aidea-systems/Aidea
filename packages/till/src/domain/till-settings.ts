import type { AccountId, BusinessUnitId, LegalEntityId } from '@bi/core';
import type { tillSettings } from '../infrastructure/db/tables/till-settings.js';

/**
 * The places the till posts to, by the part they play. The first four
 * are where a sale goes; the cash of a sale is not among them, it goes
 * to the cash register's own linked account. The last two are for cash
 * movements: the safe, and what is paid out of a drawer.
 */
export const TILL_ACCOUNT_ROLES = [
  'revenue',
  'vat',
  'consumptionTax',
  'cardReceivables',
  'safe',
  'paidOut',
] as const;
export type TillAccountRole = (typeof TILL_ACCOUNT_ROLES)[number];

/** The four accounts a sale needs, as given to and returned by the settings. */
export type TillAccounts = {
  readonly revenueAccountId: AccountId;
  readonly vatAccountId: AccountId;
  readonly consumptionTaxAccountId: AccountId;
  readonly cardReceivablesAccountId: AccountId;
};

/**
 * The two accounts cash movements need. Either may be absent (`null`):
 * the kinds of movement that need it are then refused.
 */
export type TillCashAccounts = {
  readonly safeAccountId: AccountId | null;
  readonly paidOutAccountId: AccountId | null;
};

/**
 * Domain shape of a TillSettings row: where a business unit's sales go
 * in the ledger. One per business unit, identified by it. See
 * docs/modules/till.md.
 *
 * `legalEntityId` is always the business unit's legal entity and is
 * never supplied by a caller.
 */
export type TillSettings = TillAccounts &
  TillCashAccounts & {
    readonly businessUnitId: BusinessUnitId;
    readonly tenantId: string;
    readonly legalEntityId: LegalEntityId;
    readonly metadata: Record<string, unknown>;
    readonly createdAt: Date;
    readonly updatedAt: Date;
  };

export function rowToTillSettings(row: typeof tillSettings.$inferSelect): TillSettings {
  return {
    businessUnitId: row.businessUnitId,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    revenueAccountId: row.revenueAccountId,
    vatAccountId: row.vatAccountId,
    consumptionTaxAccountId: row.consumptionTaxAccountId,
    cardReceivablesAccountId: row.cardReceivablesAccountId,
    safeAccountId: row.safeAccountId,
    paidOutAccountId: row.paidOutAccountId,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
