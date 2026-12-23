import { type Database, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';

// Deterministic test tenants for this package, distinct from the ones the
// other suites use so they never touch each other's rows.
export const ACC_TENANT_A = '00000000-0000-0000-0000-00000007ac01';
export const ACC_TENANT_B = '00000000-0000-0000-0000-00000007ac02';

// Sentinel actor IDs. They need not exist in any table.
export const ACC_USER_A = '00000000-0000-0000-0000-00000007acb1';
export const ACC_USER_B = '00000000-0000-0000-0000-00000007acb2';

export async function ensureTestTenants(serviceDb: Database): Promise<void> {
  await serviceDb
    .insert(tenants)
    .values([
      { id: ACC_TENANT_A, name: 'Accommodation Test Tenant A' },
      { id: ACC_TENANT_B, name: 'Accommodation Test Tenant B' },
    ])
    .onConflictDoNothing();
}

/**
 * Removes every row the accommodation test tenants own. Runs as the
 * superuser because the application roles have no DELETE (ADR 0009).
 *
 * Children first: a stay's invoices, charges and moved lines reference
 * reservations, and an invoice a receipt; found items reference rooms
 * and reservations; housekeeping tasks reference rooms, reservations
 * and staff; reservations reference rooms,
 * room types and rate plans; rooms reference room types. Then the
 * till's tables, the ledger, org's staff and units, and the financial
 * fixtures, in the order packages/till uses. One transaction, so the
 * deferred triggers and foreign keys validate once at COMMIT against
 * the emptied tables.
 */
export async function cleanupAccommodationTestData(superuserDb: Database): Promise<void> {
  const tenantList = `('${ACC_TENANT_A}', '${ACC_TENANT_B}')`;
  await superuserDb.transaction(async (tx) => {
    for (const table of [
      'stay_guests',
      'stay_invoices',
      'stay_bill_lines',
      'stay_charges',
      'accommodation_bill_settings',
      'minibar_checks',
      'minibar_items',
      'found_items',
      'housekeeping_tasks',
      'room_reservations',
      'rooms',
      'room_rate_plans',
      'room_types',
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
