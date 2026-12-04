/**
 * Shared database code for every module (ADR 0018).
 *
 * Holds what no single module owns: the connection factories, the
 * tenant-scoped transaction helpers required by ADR 0010, the `app`
 * schema namespace, the branded-ID column helper, the migration runner,
 * and the Drizzle definitions of the control-plane tables.
 *
 * Modules import these from here and from nowhere else.
 */

export { appSchema } from './app-schema.js';
export { brandedIdColumn } from './branded-id-column.js';
export {
  type Database,
  type DbClientOptions,
  getServiceModeDb,
  getUserModeDb,
} from './client.js';
export {
  type ModuleMigrations,
  type RunAllMigrationsOptions,
  journalTableFor,
  orderModuleMigrations,
  runAllMigrations,
} from './migrate.js';
export { tenants } from './tables/tenants.js';
export { userTenantAccess } from './tables/user-tenant-access.js';
export {
  type TenantTx,
  withExplicitTenant,
  withTenantTx,
} from './with-tenant-tx.js';
