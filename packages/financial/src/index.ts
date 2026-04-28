/**
 * Implementation of the financial module.
 *
 * LOB modules should import from @bi/financial-api, not from here.
 * apps/api imports from here at the composition root to wire up the
 * module registry.
 *
 * Exports will be added incrementally.
 */

export {
  type Database,
  type DbClientOptions,
  getUserModeDb,
  getServiceModeDb,
} from './infrastructure/db/client.js';
export {
  type TenantTx,
  withTenantTx,
  withExplicitTenant,
} from './infrastructure/db/with-tenant-tx.js';
export { userTenantAccess } from './infrastructure/db/tables/user-tenant-access.js';
export { tenants } from './infrastructure/db/tables/tenants.js';
export {
  legalEntities,
  type LegalEntityVatId,
  type LegalEntityFiscalYearStart,
} from './infrastructure/db/tables/legal-entities.js';
export {
  parties,
  type PartyType,
  type PartyRelationships,
} from './infrastructure/db/tables/parties.js';
