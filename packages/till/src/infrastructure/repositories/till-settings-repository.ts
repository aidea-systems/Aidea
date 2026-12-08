import type { BusinessUnitId, LegalEntityId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { eq, sql } from 'drizzle-orm';
import {
  type TillAccounts,
  type TillCashAccounts,
  type TillSettings,
  rowToTillSettings,
} from '../../domain/till-settings.js';
import { tillSettings } from '../db/tables/till-settings.js';

/** The till settings of a business unit, or `null` when the till is not set up there. */
export async function findTillSettings(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<TillSettings | null> {
  const rows = await tx
    .select()
    .from(tillSettings)
    .where(eq(tillSettings.businessUnitId, businessUnitId))
    .limit(1);
  const row = rows[0];
  return row ? rowToTillSettings(row) : null;
}

export type TillSettingsWriteData = TillAccounts &
  TillCashAccounts & {
    tenantId: string;
    businessUnitId: BusinessUnitId;
    legalEntityId: LegalEntityId;
  };

/**
 * Write the one row of a business unit: insert it, or replace the
 * accounts of the row that is there, the two optional ones included (a
 * `null` clears one). `metadata` and `created_at` of an
 * existing row are kept.
 */
export async function writeTillSettings(
  tx: TenantTx,
  data: TillSettingsWriteData,
): Promise<TillSettings> {
  const accounts = {
    revenueAccountId: data.revenueAccountId,
    vatAccountId: data.vatAccountId,
    consumptionTaxAccountId: data.consumptionTaxAccountId,
    cardReceivablesAccountId: data.cardReceivablesAccountId,
    safeAccountId: data.safeAccountId,
    paidOutAccountId: data.paidOutAccountId,
  };
  const written = await tx
    .insert(tillSettings)
    .values({
      tenantId: data.tenantId,
      businessUnitId: data.businessUnitId,
      legalEntityId: data.legalEntityId,
      ...accounts,
    })
    .onConflictDoUpdate({
      target: tillSettings.businessUnitId,
      set: { ...accounts, updatedAt: sql`now()` },
    })
    .returning();
  const row = written[0];
  if (!row) {
    throw new Error('writeTillSettings: returning() yielded no row');
  }
  return rowToTillSettings(row);
}
