import { type Database, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';

// Deterministic test tenants for this package, distinct from the ones the
// other suites use so they never touch each other's rows.
export const TASKS_TENANT_A = '00000000-0000-0000-0000-00000007ad01';
export const TASKS_TENANT_B = '00000000-0000-0000-0000-00000007ad02';

// Sentinel actor IDs. They need not exist in any table.
export const TASKS_USER_A = '00000000-0000-0000-0000-00000007adb1';
export const TASKS_USER_B = '00000000-0000-0000-0000-00000007adb2';
// A second user of tenant A: the colleague who reads what the first wrote.
export const TASKS_USER_A2 = '00000000-0000-0000-0000-00000007adb3';

export async function ensureTestTenants(serviceDb: Database): Promise<void> {
  await serviceDb
    .insert(tenants)
    .values([
      { id: TASKS_TENANT_A, name: 'Tasks Test Tenant A' },
      { id: TASKS_TENANT_B, name: 'Tasks Test Tenant B' },
    ])
    .onConflictDoNothing();
}

/**
 * Removes every row the tasks test tenants own. Runs as the superuser
 * because the application roles have no DELETE (ADR 0009).
 *
 * Children first: links name tasks, tasks name templates and staff;
 * handover notes name only the venue.
 * Then org's staff and units and the financial fixtures, in the order
 * packages/table-service uses. One transaction, so deferred foreign
 * keys validate once at COMMIT against the emptied tables.
 */
export async function cleanupTasksTestData(superuserDb: Database): Promise<void> {
  const tenantList = `('${TASKS_TENANT_A}', '${TASKS_TENANT_B}')`;
  await superuserDb.transaction(async (tx) => {
    for (const table of [
      'handover_notes',
      'task_links',
      'tasks',
      'task_templates',
      'staff_sessions',
      'staff_business_units',
      'staff_members',
      'business_unit_modules',
      'business_units',
      'party_tax_ids',
      'parties',
      'legal_entities',
    ]) {
      await tx.execute(sql.raw(`delete from app.${table} where tenant_id in ${tenantList}`));
    }
  });
}
