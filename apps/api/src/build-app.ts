import type { GuestRegistrationPort } from '@bi/accommodation';
import { articleLookup } from '@bi/catalog';
import type { ModuleRegistry } from '@bi/core';
import type { Database } from '@bi/db';
import {
  accountLookup,
  cashRegisterLookup,
  ledgerPosting,
  legalEntityLookup,
  taxClassLookup,
} from '@bi/financial';
import { type Preset, businessUnitLookup, staffDirectory, staffSessionLookup } from '@bi/org';
import { type FiscalizationPort, type TillDeps, createReceiptIssuing } from '@bi/till';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { ROLES, accessRoles } from './access.js';
import { createFiscalization } from './fiscalization.js';
import { createGuestRegistration } from './guest-registration.js';
import type { JwtVerifier } from './http/auth/verify-jwt.js';
import { registerAccessGuard } from './http/lib/access-guard.js';
import { authPlugin } from './http/middleware/auth.js';
import { ROUTE_ACCESS } from './http/route-access.js';
import { accommodationRoutes } from './http/routes/accommodation/accommodation.js';
import { accountsRoutes } from './http/routes/accounts.js';
import { bankAccountsRoutes } from './http/routes/bank-accounts.js';
import { businessPremisesRoutes } from './http/routes/business-premises.js';
import { cashRegistersRoutes } from './http/routes/cash-registers.js';
import { catalogRoutes } from './http/routes/catalog/catalog.js';
import { exceptionsRoutes } from './http/routes/exceptions.js';
import { healthRoutes } from './http/routes/health.js';
import { legalEntitiesRoutes } from './http/routes/legal-entities.js';
import { meRoutes } from './http/routes/me.js';
import { businessUnitsRoutes } from './http/routes/org/business-units.js';
import { moduleSwitchesRoutes } from './http/routes/org/module-switches.js';
import { staffRoutes } from './http/routes/org/staff.js';
import { usersRoutes } from './http/routes/org/users.js';
import { organizationRoutes } from './http/routes/organization.js';
import { overviewRoutes } from './http/routes/overview.js';
import { partiesRoutes } from './http/routes/parties.js';
import { periodsRoutes } from './http/routes/periods.js';
import { sourceRecordsRoutes } from './http/routes/source-records.js';
import { tableServiceRoutes } from './http/routes/table-service/table-service.js';
import { tasksRoutes } from './http/routes/tasks/tasks.js';
import { taxClassesRoutes } from './http/routes/tax-classes.js';
import { tillRoutes } from './http/routes/till/till.js';
import { transactionsRoutes } from './http/routes/transactions.js';
import { whoamiRoutes } from './http/routes/whoami.js';
import { moduleRegistry, presets } from './modules.js';

/**
 * Composition root extracted as a factory so production startup and
 * integration tests both go through the same wiring path. Adding a new
 * authenticated route module means registering it inside the inner scope
 * here (alongside whoamiRoutes); a new public route registers as a sibling
 * of the inner scope at the outer app level.
 */

export interface BuildAppOptions {
  serviceDb: Database;
  userDb: Database;
  jwtVerifier: JwtVerifier;
  fastify?: FastifyServerOptions;
  /**
   * The module registry and preset list. Defaults to the real ones from
   * `./modules.ts`; tests pass their own to exercise switchable modules
   * before any exists.
   */
  modules?: { registry: ModuleRegistry; presets: readonly Preset[] };
  /**
   * The current time, for the few places that need it (PIN lockouts,
   * when a period may be closed, the time of issue of a receipt).
   * Defaults to the real clock; tests pass their own so that time can
   * be moved instead of waited for.
   */
  clock?: () => Date;
  /**
   * What fiscalizes the till's receipts (ADR 0022, decision 6).
   * `main.ts` passes the one its configuration names. Left out, it is
   * the simulator on this app's clock, which is the only implementation
   * there is and what tests want; a test that needs fiscalization to
   * fail passes its own.
   */
  fiscalization?: FiscalizationPort;
  /**
   * Where a hotel's guests are reported (ADR 0027, decision 6). `main.ts`
   * passes the one its configuration names; left out, the simulator on
   * this app's clock. A test that needs reporting to fail passes its own.
   */
  guestRegistration?: GuestRegistrationPort;
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify(opts.fastify ?? { logger: false });
  const modules = opts.modules ?? { registry: moduleRegistry, presets };
  const clock = opts.clock ?? (() => new Date());
  const fiscalization = opts.fiscalization ?? createFiscalization('simulated', { clock });
  const guestRegistration =
    opts.guestRegistration ?? createGuestRegistration('simulated', { clock });

  // Encapsulation is the gating mechanism for unauthenticated routes.
  // Public routes (healthRoutes) register at the outer scope; everything
  // requiring auth registers inside the inner encapsulation context that
  // also hosts the auth plugin, so the onRequest hook is scoped to that
  // context only.
  await app.register(healthRoutes);
  await app.register(async (protectedScope) => {
    await protectedScope.register(authPlugin, {
      serviceDb: opts.serviceDb,
      jwtVerifier: opts.jwtVerifier,
    });
    // Roles (ADR 0026): from here on every route in this scope must have
    // a line in the route access table, and is asked of the caller's
    // grants before its handler runs.
    registerAccessGuard(protectedScope, { userDb: opts.userDb, routes: ROUTE_ACCESS });
    await protectedScope.register(whoamiRoutes);
    await protectedScope.register(meRoutes, { userDb: opts.userDb });
    await protectedScope.register(legalEntitiesRoutes, { userDb: opts.userDb });
    await protectedScope.register(partiesRoutes, { userDb: opts.userDb });
    await protectedScope.register(accountsRoutes, { userDb: opts.userDb });
    await protectedScope.register(bankAccountsRoutes, { userDb: opts.userDb });
    await protectedScope.register(periodsRoutes, { userDb: opts.userDb, clock });
    await protectedScope.register(sourceRecordsRoutes, { userDb: opts.userDb });
    await protectedScope.register(transactionsRoutes, { userDb: opts.userDb });
    await protectedScope.register(taxClassesRoutes, { userDb: opts.userDb });
    await protectedScope.register(businessPremisesRoutes, { userDb: opts.userDb });
    await protectedScope.register(cashRegistersRoutes, { userDb: opts.userDb });
    // org module. Its calls into the financial module go through the
    // interface in @bi/financial-api; the implementation is handed over here.
    await protectedScope.register(businessUnitsRoutes, {
      userDb: opts.userDb,
      deps: {
        legalEntities: legalEntityLookup,
        modules: modules.registry,
        presets: modules.presets,
      },
    });
    await protectedScope.register(moduleSwitchesRoutes, {
      userDb: opts.userDb,
      deps: { modules: modules.registry },
      presets: modules.presets,
    });
    await protectedScope.register(staffRoutes, { userDb: opts.userDb, clock });
    // Who the users are and what they hold. The list of roles is this
    // root's (./access.ts): org stores grants and does not know roles.
    await protectedScope.register(usersRoutes, {
      userDb: opts.userDb,
      deps: { roles: accessRoles, legalEntities: legalEntityLookup },
      roleIds: Object.keys(ROLES),
    });
    // catalog module: the first switchable one. Its routes sit behind the
    // module guard; its calls into org and financial go through their
    // -api interfaces, with the implementations handed over here.
    await protectedScope.register(catalogRoutes, {
      userDb: opts.userDb,
      guardDeps: { modules: modules.registry },
      deps: { businessUnits: businessUnitLookup, taxClasses: taxClassLookup },
    });
    // till module: rings up articles and issues receipts. It reaches
    // catalog, org and financial only through their -api interfaces; the
    // ledger it posts to is financial's posting service, on the till's
    // own transaction (ADR 0017).
    const tillDeps: TillDeps = {
      clock,
      businessUnits: businessUnitLookup,
      staffSessions: staffSessionLookup,
      legalEntities: legalEntityLookup,
      accounts: accountLookup,
      cashRegisters: cashRegisterLookup,
      taxClasses: taxClassLookup,
      articles: articleLookup,
      ledger: ledgerPosting,
      fiscalization,
    };
    await protectedScope.register(tillRoutes, {
      userDb: opts.userDb,
      guardDeps: { modules: modules.registry },
      deps: tillDeps,
    });
    // table-service module: what a table has ordered until it pays. It
    // reaches catalog and org through their -api interfaces, and the
    // till through `ReceiptIssuing`, built here from the very
    // dependencies the till's own routes use: a tab's receipt and a
    // sale over the counter share one clock, one ledger and one
    // fiscalization port (ADR 0023).
    await protectedScope.register(tableServiceRoutes, {
      userDb: opts.userDb,
      guardDeps: { modules: modules.registry },
      deps: {
        clock,
        businessUnits: businessUnitLookup,
        staffSessions: staffSessionLookup,
        articles: articleLookup,
        receipts: createReceiptIssuing(tillDeps),
      },
    });
    // accommodation module: the rooms a venue lets, the reservations
    // that hold them and the guests' bills. It reaches org and
    // financial through their -api interfaces, and the till through
    // `ReceiptIssuing`, like table service: a guest's invoice is a
    // receipt of the till, issued with the till's own clock, ledger and
    // fiscalization port (ADR 0025).
    const accommodationDeps = {
      clock,
      businessUnits: businessUnitLookup,
      taxClasses: taxClassLookup,
      accounts: accountLookup,
      receipts: createReceiptIssuing(tillDeps),
      staff: staffDirectory,
      guestRegistration,
    };
    await protectedScope.register(accommodationRoutes, {
      userDb: opts.userDb,
      guardDeps: { modules: modules.registry },
      deps: accommodationDeps,
    });
    // tasks module: work for a venue's departments. It reaches org
    // through its -api interfaces and knows no other module. What a
    // task is about (a room, a stay) is checked by this root before
    // the module writes, in `http/lib/task-subjects.ts` (ADR 0028).
    await protectedScope.register(tasksRoutes, {
      userDb: opts.userDb,
      guardDeps: { modules: modules.registry },
      modules: modules.registry,
      deps: { clock, businessUnits: businessUnitLookup, staff: staffDirectory },
    });
    // The owner's overview belongs to no module: it reads business units
    // from org and figures from financial, which only this root may do.
    await protectedScope.register(overviewRoutes, { userDb: opts.userDb, clock });
    // So do the group's exceptions: they ask each module that has
    // findings for those of a venue, with the dependencies its own
    // routes use.
    await protectedScope.register(exceptionsRoutes, {
      userDb: opts.userDb,
      modules: modules.registry,
      till: tillDeps,
      accommodation: accommodationDeps,
    });
    // So does the organization tree: the tenant's name, legal entities
    // from financial, business units from org.
    await protectedScope.register(organizationRoutes, {
      userDb: opts.userDb,
      serviceDb: opts.serviceDb,
    });
  });

  return app;
}
