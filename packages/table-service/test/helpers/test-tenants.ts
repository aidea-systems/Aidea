import { type Database, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';

// Deterministic test tenants for this package, distinct from the ones the
// other suites use so they never touch each other's rows.
export const TS_TENANT_A = '00000000-0000-0000-0000-00000007ab01';
export const TS_TENANT_B = '00000000-0000-0000-0000-00000007ab02';

// Sentinel actor IDs. They need not exist in any table.
export const TS_USER_A = '00000000-0000-0000-0000-00000007abb1';
export const TS_USER_B = '00000000-0000-0000-0000-00000007abb2';

export async function ensureTestTenants(serviceDb: Database): Promise<void> {
  await serviceDb
    .insert(tenants)
    .values([
      { id: TS_TENANT_A, name: 'Table Service Test Tenant A' },
      { id: TS_TENANT_B, name: 'Table Service Test Tenant B' },
    ])
    .onConflictDoNothing();
}

/**
 * Removes every row the table-service test tenants own. Runs as the
 * superuser because the application roles have no DELETE (ADR 0009).
 *
 * Children first. This module's tables come before everything they
 * point at: tab lines reference tabs and articles; tabs reference
 * receipts, dining tables and staff. Then the till's tables, the
 * ledger, the catalog, org's staff and units, and the financial
 * fixtures, in the order packages/till uses. One transaction, so the
 * deferred triggers and foreign keys validate once at COMMIT against
 * the emptied tables.
 */
export async function cleanupTableServiceTestData(superuserDb: Database): Promise<void> {
  const tenantList = `('${TS_TENANT_A}', '${TS_TENANT_B}')`;
  await superuserDb.transaction(async (tx) => {
    for (const table of [
      'tab_lines',
      'tabs',
      'dining_tables',
      'dining_areas',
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
