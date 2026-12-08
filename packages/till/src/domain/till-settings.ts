import type { AccountId, BusinessUnitId, LegalEntityId } from '@bi/core';
import type { tillSettings } from '../infrastructure/db/tables/till-settings.js';

/**
 * The four places a sale is posted to, by the part they play. Cash is
 * not among them: it goes to the cash register's own linked account.
 */
export const TILL_ACCOUNT_ROLES = ['revenue', 'vat', 'consumptionTax', 'cardReceivables'] as const;
export type TillAccountRole = (typeof TILL_ACCOUNT_ROLES)[number];

/** The four accounts, as given to and returned by the settings. */
export type TillAccounts = {
  readonly revenueAccountId: AccountId;
  readonly vatAccountId: AccountId;
  readonly consumptionTaxAccountId: AccountId;
  readonly cardReceivablesAccountId: AccountId;
};

/**
 * Domain shape of a TillSettings row: where a business unit's sales go
 * in the ledger. One per business unit, identified by it. See
 * docs/modules/till.md.
 *
 * `legalEntityId` is always the business unit's legal entity and is
 * never supplied by a caller.
 */
export type TillSettings = TillAccounts & {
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
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
