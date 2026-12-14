import { type Database, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';

// Deterministic test tenants for this package, distinct from the ones the
// financial and apps/api suites use so the suites never touch each other's
// rows. Idempotent across runs (`onConflictDoNothing`).
export const ORG_TENANT_A = '00000000-0000-0000-0000-00000000c101';
export const ORG_TENANT_B = '00000000-0000-0000-0000-00000000c102';

// Sentinel actor IDs. They need not exist in any table.
export const ORG_USER_A = '00000000-0000-0000-0000-00000000c1b1';
export const ORG_USER_B = '00000000-0000-0000-0000-00000000c1b2';

export async function ensureTestTenants(serviceDb: Database): Promise<void> {
  await serviceDb
    .insert(tenants)
    .values([
      { id: ORG_TENANT_A, name: 'Org Test Tenant A' },
      { id: ORG_TENANT_B, name: 'Org Test Tenant B' },
    ])
    .onConflictDoNothing();
}

/**
 * Removes every row the org test tenants own. Runs as the superuser
 * because the application roles have no DELETE (ADR 0009).
 *
 * `business_unit_modules` goes first, then `business_units`: each
 * references the next, and `business_units` references `legal_entities`. The
 * legal-entity fixtures these tests create through the financial module
 * (a legal entity plus its self-Party) are then removed in the same
 * transaction, so the deferred FKs between `parties` and `legal_entities`
 * validate once at COMMIT.
 */
export async function cleanupOrgTestData(superuserDb: Database): Promise<void> {
  const tenantList = `('${ORG_TENANT_A}', '${ORG_TENANT_B}')`;
  await superuserDb.transaction(async (tx) => {
    for (const table of [
      // Grants reference business units and legal entities.
      'access_grants',
      // Profiles reference staff members.
      'user_profiles',
      // Staff sessions and assignments reference staff and business units.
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
