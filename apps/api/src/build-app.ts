import type { ModuleRegistry } from '@bi/core';
import type { Database } from '@bi/db';
import { legalEntityLookup, taxClassLookup } from '@bi/financial';
import { type Preset, businessUnitLookup } from '@bi/org';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { JwtVerifier } from './http/auth/verify-jwt.js';
import { authPlugin } from './http/middleware/auth.js';
import { accountsRoutes } from './http/routes/accounts.js';
import { bankAccountsRoutes } from './http/routes/bank-accounts.js';
import { businessPremisesRoutes } from './http/routes/business-premises.js';
import { cashRegistersRoutes } from './http/routes/cash-registers.js';
import { catalogRoutes } from './http/routes/catalog/catalog.js';
import { healthRoutes } from './http/routes/health.js';
import { legalEntitiesRoutes } from './http/routes/legal-entities.js';
import { businessUnitsRoutes } from './http/routes/org/business-units.js';
import { moduleSwitchesRoutes } from './http/routes/org/module-switches.js';
import { staffRoutes } from './http/routes/org/staff.js';
import { organizationRoutes } from './http/routes/organization.js';
import { overviewRoutes } from './http/routes/overview.js';
import { partiesRoutes } from './http/routes/parties.js';
import { periodsRoutes } from './http/routes/periods.js';
import { sourceRecordsRoutes } from './http/routes/source-records.js';
import { taxClassesRoutes } from './http/routes/tax-classes.js';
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
   * when a period may be closed).
   * Defaults to the real clock; tests pass their own so that time can
   * be moved instead of waited for.
   */
  clock?: () => Date;
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify(opts.fastify ?? { logger: false });
  const modules = opts.modules ?? { registry: moduleRegistry, presets };
  const clock = opts.clock ?? (() => new Date());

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
    await protectedScope.register(whoamiRoutes);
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
    // catalog module: the first switchable one. Its routes sit behind the
    // module guard; its calls into org and financial go through their
    // -api interfaces, with the implementations handed over here.
    await protectedScope.register(catalogRoutes, {
      userDb: opts.userDb,
      guardDeps: { modules: modules.registry },
      deps: { businessUnits: businessUnitLookup, taxClasses: taxClassLookup },
    });
    // The owner's overview belongs to no module: it reads business units
    // from org and figures from financial, which only this root may do.
    await protectedScope.register(overviewRoutes, { userDb: opts.userDb });
    // So does the organization tree: the tenant's name, legal entities
    // from financial, business units from org.
    await protectedScope.register(organizationRoutes, {
      userDb: opts.userDb,
      serviceDb: opts.serviceDb,
    });
  });

  return app;
}
