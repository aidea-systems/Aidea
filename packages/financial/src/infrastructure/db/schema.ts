/**
 * Drizzle schema entry-point for the financial module. All tables live in the
 * `app` schema (ADR 0006).
 *
 * The `appSchema` namespace itself is defined in `./app-schema.ts` so the
 * table files can import it without creating an import cycle through this
 * file's table re-exports.
 *
 * When you add a new entity:
 *   1. Add its prose description to docs/domain-model.md first
 *   2. Define the table in ./tables/<entity>.ts (importing appSchema from ../app-schema.js)
 *   3. Re-export from this file so drizzle-kit picks it up
 *   4. Run `pnpm db:generate` to emit a migration SQL file
 *   5. Read the generated SQL — never commit unreviewed migrations
 *   6. Append RLS, grants, and any application-domain constraints
 *   7. Run `pnpm db:migrate` locally to verify
 */

export { appSchema } from './app-schema.js';

// Control-plane tables (no tenant_id; cross-tenant by design — see ADR 0010).
export { tenants } from './tables/tenants.js';
export { userTenantAccess } from './tables/user-tenant-access.js';

// Tenant-scoped business tables.
export { legalEntities } from './tables/legal-entities.js';
export { parties } from './tables/parties.js';
export { partyTaxIds } from './tables/party-tax-ids.js';
export { accounts } from './tables/accounts.js';
export { bankAccounts } from './tables/bank-accounts.js';
export { periods } from './tables/periods.js';
export { sourceRecords } from './tables/source-records.js';
export { transactions } from './tables/transactions.js';
export { transactionLegs } from './tables/transaction-legs.js';
