import { type Database, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';

// Deterministic test tenants for this package, distinct from the ones the
// other suites use so they never touch each other's rows.
export const TILL_TENANT_A = '00000000-0000-0000-0000-000000007a01';
export const TILL_TENANT_B = '00000000-0000-0000-0000-000000007a02';

// Sentinel actor IDs. They need not exist in any table.
export const TILL_USER_A = '00000000-0000-0000-0000-000000007ab1';
export const TILL_USER_B = '00000000-0000-0000-0000-000000007ab2';

export async function ensureTestTenants(serviceDb: Database): Promise<void> {
  await serviceDb
    .insert(tenants)
    .values([
      { id: TILL_TENANT_A, name: 'Till Test Tenant A' },
      { id: TILL_TENANT_B, name: 'Till Test Tenant B' },
    ])
    .onConflictDoNothing();
}

/**
 * Removes every row the till test tenants own. Runs as the superuser
 * because the application roles have no DELETE (ADR 0009).
 *
 * Children first. The till's own tables come before everything they
 * point at: receipts reference ledger entries, staff, till shifts, till
 * registers and (through their lines) articles and tax classes; till
 * shifts reference till registers and staff; till registers
 * reference cash registers; till settings reference accounts. Then the
 * ledger, the catalog, org's staff and units, and the financial
 * fixtures. One transaction, so the deferred balance trigger and the
 * deferred FKs between `parties` and `legal_entities` validate once at
 * COMMIT against the emptied tables.
 */
export async function cleanupTillTestData(superuserDb: Database): Promise<void> {
  const tenantList = `('${TILL_TENANT_A}', '${TILL_TENANT_B}')`;
  await superuserDb.transaction(async (tx) => {
    for (const table of [
      'receipt_taxes',
      'receipt_lines',
      'receipts',
      'till_cash_movements',
      'till_shifts',
      'till_register_years',
      'till_registers',
      'till_settings',
      'transaction_legs',
      'transactions',
      'articles',
      'article_groups',
      'staff_sessions',
      'staff_business_units',
      'staff_members',
      'business_unit_modules',
      'business_units',
      'cash_registers',
      'business_premises',
      'tax_classes',
      'periods',
      'accounts',
      'party_tax_ids',
      'parties',
      'legal_entities',
    ]) {
      await tx.execute(sql.raw(`delete from app.${table} where tenant_id in ${tenantList}`));
    }
  });
}
