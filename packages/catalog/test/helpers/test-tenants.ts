import { type Database, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';

// Deterministic test tenants for this package, distinct from the ones the
// other suites use so they never touch each other's rows.
export const CATALOG_TENANT_A = '00000000-0000-0000-0000-00000000ca01';
export const CATALOG_TENANT_B = '00000000-0000-0000-0000-00000000ca02';

// Sentinel actor IDs. They need not exist in any table.
export const CATALOG_USER_A = '00000000-0000-0000-0000-00000000cab1';
export const CATALOG_USER_B = '00000000-0000-0000-0000-00000000cab2';

export async function ensureTestTenants(serviceDb: Database): Promise<void> {
  await serviceDb
    .insert(tenants)
    .values([
      { id: CATALOG_TENANT_A, name: 'Catalog Test Tenant A' },
      { id: CATALOG_TENANT_B, name: 'Catalog Test Tenant B' },
    ])
    .onConflictDoNothing();
}

/**
 * Removes every row the catalog test tenants own. Runs as the superuser
 * because the application roles have no DELETE (ADR 0009).
 *
 * Children first: articles reference groups, business units and tax
 * classes; groups reference business units; the org and financial
 * fixtures (business units, tax classes, legal entities with their
 * self-Party) follow. One transaction, so the deferred FKs between
 * `parties` and `legal_entities` validate once at COMMIT.
 */
export async function cleanupCatalogTestData(superuserDb: Database): Promise<void> {
  const tenantList = `('${CATALOG_TENANT_A}', '${CATALOG_TENANT_B}')`;
  await superuserDb.transaction(async (tx) => {
    for (const table of [
      'articles',
      'article_groups',
      'business_unit_modules',
      'business_units',
      'tax_classes',
      'party_tax_ids',
      'parties',
      'legal_entities',
    ]) {
      await tx.execute(sql.raw(`delete from app.${table} where tenant_id in ${tenantList}`));
    }
  });
}
