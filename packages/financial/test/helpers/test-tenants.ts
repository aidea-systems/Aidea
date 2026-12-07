import { type Database, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';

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
 * Removes all rows belonging to the financial test tenants from
 * `transaction_legs`, `transactions`, `cash_registers`, `business_premises`,
 * `source_records`, `tax_classes`, `periods`,
 * `bank_accounts`, `accounts`, `party_tax_ids`, `parties`, and
 * `legal_entities`. Uses the superuser connection because `app_service`
 * does not have DELETE on these tables (ADR 0009 — no hard deletes via
 * the application path; tests are out-of-band).
 *
 * Wrapped in a single transaction so the bidirectional `DEFERRABLE
 * INITIALLY DEFERRED` FKs between parties and legal_entities validate
 * at COMMIT — rather than statement-by-statement. Other child→parent
 * FKs (`party_tax_ids → parties`, `accounts → legal_entities`,
 * `accounts.parent_id → accounts`, `bank_accounts → parties`/`accounts`,
 * `periods → legal_entities`, `source_records → legal_entities`,
 * `transaction_legs → transactions`/`accounts`/`parties`/`bank_accounts`,
 * `transactions → legal_entities`) are immediate-mode, so the deletion
 * ordering is: child tables first, then parent (parties + legal_entities
 * within the deferred-FK window).
 *
 * `transaction_legs` deletes first because it references transactions,
 * accounts, parties, and bank_accounts via composite FKs. The balance
 * trigger on transaction_legs is DEFERRABLE INITIALLY DEFERRED and
 * fires at COMMIT — by the time it fires, the transactions parent rows
 * have also been deleted, so the trigger function aggregates over
 * empty leg sets (sum=0=0; balanced) and the trigger passes.
 *
 * `cash_registers` deletes right after the ledger tables: legs reference
 * it, and it references `business_premises` and `accounts`.
 *
 * `transactions`, `source_records`, `periods`, and `bank_accounts`
 * delete next because they reference `legal_entities` and (for
 * bank_accounts) also `parties` and `accounts` via composite FKs.
 */
export async function cleanupFinancialTestData(superuserDb: Database): Promise<void> {
  await superuserDb.transaction(async (tx) => {
    await tx.execute(
      sql.raw(
        `delete from app.transaction_legs where tenant_id in ('${FINANCIAL_TENANT_A}', '${FINANCIAL_TENANT_B}')`,
      ),
    );
    await tx.execute(
      sql.raw(
        `delete from app.transactions where tenant_id in ('${FINANCIAL_TENANT_A}', '${FINANCIAL_TENANT_B}')`,
      ),
    );
    await tx.execute(
      sql.raw(
        `delete from app.cash_registers where tenant_id in ('${FINANCIAL_TENANT_A}', '${FINANCIAL_TENANT_B}')`,
      ),
    );
    await tx.execute(
      sql.raw(
        `delete from app.business_premises where tenant_id in ('${FINANCIAL_TENANT_A}', '${FINANCIAL_TENANT_B}')`,
      ),
    );
    await tx.execute(
      sql.raw(
        `delete from app.source_records where tenant_id in ('${FINANCIAL_TENANT_A}', '${FINANCIAL_TENANT_B}')`,
      ),
    );
    await tx.execute(
      sql.raw(
        `delete from app.tax_classes where tenant_id in ('${FINANCIAL_TENANT_A}', '${FINANCIAL_TENANT_B}')`,
      ),
    );
    await tx.execute(
      sql.raw(
        `delete from app.periods where tenant_id in ('${FINANCIAL_TENANT_A}', '${FINANCIAL_TENANT_B}')`,
      ),
    );
    await tx.execute(
      sql.raw(
        `delete from app.bank_accounts where tenant_id in ('${FINANCIAL_TENANT_A}', '${FINANCIAL_TENANT_B}')`,
      ),
    );
    await tx.execute(
      sql.raw(
        `delete from app.accounts where tenant_id in ('${FINANCIAL_TENANT_A}', '${FINANCIAL_TENANT_B}')`,
      ),
    );
    await tx.execute(
      sql.raw(
        `delete from app.party_tax_ids where tenant_id in ('${FINANCIAL_TENANT_A}', '${FINANCIAL_TENANT_B}')`,
      ),
    );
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
