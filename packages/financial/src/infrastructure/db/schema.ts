/**
 * Drizzle schema entry-point for the financial module. All tables live in the
 * `app` schema (ADR 0006).
 *
 * The `appSchema` namespace and the control-plane table definitions live
 * in `@bi/db` (ADR 0018). They are re-exported here, and only here, because
 * this file is drizzle-kit's view of everything this module's migrations
 * folder manages - and that folder also created those tables.
 *
 * When you add a new entity:
 *   1. Add its prose description to docs/domain-model.md first
 *   2. Define the table in ./tables/<entity>.ts (importing appSchema from @bi/db)
 *   3. Re-export from this file so drizzle-kit picks it up
 *   4. Run `pnpm db:generate` to emit a migration SQL file
 *   5. Read the generated SQL — never commit unreviewed migrations
 *   6. Append RLS, grants, and any application-domain constraints
 *   7. Run `pnpm db:migrate` locally to verify
 */

// Control-plane tables (no tenant_id; cross-tenant by design — see ADR 0010)
// and the schema namespace, defined in @bi/db.
export { appSchema, tenants, userTenantAccess } from '@bi/db';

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
export { taxClasses } from './tables/tax-classes.js';
export { businessPremises } from './tables/business-premises.js';
export { cashRegisters } from './tables/cash-registers.js';
