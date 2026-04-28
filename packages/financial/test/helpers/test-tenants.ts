import { sql } from 'drizzle-orm';
import { type Database, tenants } from '../../src/index.js';

// Deterministic test tenants. Idempotent across runs (`onConflictDoNothing`).
// UUIDs distinct from the apps/api integration test fixtures so the suites
// can coexist without colliding on the same tenant rows.
export const FINANCIAL_TENANT_A = '00000000-0000-0000-0000-00000000fa01';
export const FINANCIAL_TENANT_B = '00000000-0000-0000-0000-00000000fa02';

// Sentinel actor IDs for `withExplicitTenant`. Need not exist in any table.
export const FINANCIAL_USER_A = '00000000-0000-0000-0000-00000000fb01';
export const FINANCIAL_USER_B = '00000000-0000-0000-0000-00000000fb02';

export async function ensureTestTenants(serviceDb: Database): Promise<void> {
  await serviceDb
    .insert(tenants)
    .values([
      { id: FINANCIAL_TENANT_A, name: 'Financial Test Tenant A' },
      { id: FINANCIAL_TENANT_B, name: 'Financial Test Tenant B' },
    ])
    .onConflictDoNothing();
}

/**
 * Removes all `parties` and `legal_entities` rows belonging to the financial
 * test tenants. Uses the superuser connection because `app_service` does not
 * have DELETE on these tables (ADR 0009 — no hard deletes via the
 * application path; tests are out-of-band).
 *
 * Wrapped in a single transaction so the bidirectional `DEFERRABLE INITIALLY
 * DEFERRED` FKs validate at COMMIT — when both tables are empty for these
 * tenants — rather than statement-by-statement. Outside a transaction, the
 * first DELETE would fire the opposing FK against still-present rows.
 */
export async function cleanupFinancialTestData(superuserDb: Database): Promise<void> {
  await superuserDb.transaction(async (tx) => {
    await tx.execute(
      sql.raw(
        `delete from app.parties where tenant_id in ('${FINANCIAL_TENANT_A}', '${FINANCIAL_TENANT_B}')`,
      ),
    );
    await tx.execute(
      sql.raw(
        `delete from app.legal_entities where tenant_id in ('${FINANCIAL_TENANT_A}', '${FINANCIAL_TENANT_B}')`,
      ),
    );
  });
}
