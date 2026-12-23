import type { AccommodationDeps } from '@bi/accommodation';
import type { Database } from '@bi/db';
import type { ModuleSwitchDeps } from '@bi/org';
import type { FastifyPluginAsync } from 'fastify';
import { registerModuleGuard } from '../../lib/module-guard.js';
import { registerBillRoutes } from './bill.js';
import type { AccommodationRouteContext } from './context.js';
import { registerFoundItemRoutes } from './found-items.js';
import { registerFrontDeskRoutes } from './front-desk.js';
import { registerGuestRoutes } from './guests.js';
import { registerHousekeepingRoutes } from './housekeeping.js';
import { registerMinibarRoutes } from './minibar.js';
import { registerReservationRoutes } from './reservations.js';
import { registerSetupRoutes } from './setup.js';

/**
 * The accommodation module's routes. See docs/modules/accommodation.md
 * and ADR 0024.
 *
 * Everything sits under `/v1/business-units/:unitId/accommodation/` and
 * behind the module guard for `accommodation` (ADR 0018), so before any
 * handler here runs the business unit exists in the caller's tenant and
 * the module is switched on for it. Switched off, every route answers
 * `403 module_not_enabled`, reads included; rooms and reservations stay.
 *
 * The handlers take the business unit from the guard, never from a
 * request body.
 */
export interface AccommodationRoutesOptions {
  userDb: Database;
  /** The module registry, for the guard. */
  guardDeps: ModuleSwitchDeps;
  /** What accommodation needs from `org`, and the clock, wired by the composition root. */
  deps: AccommodationDeps;
}

export const accommodationRoutes: FastifyPluginAsync<AccommodationRoutesOptions> = async (
  app,
  opts,
) => {
  const makeGuard = registerModuleGuard(app, { userDb: opts.userDb, deps: opts.guardDeps });
  const context: AccommodationRouteContext = {
    userDb: opts.userDb,
    deps: opts.deps,
    guard: makeGuard('accommodation'),
  };
  registerSetupRoutes(app, context);
  registerReservationRoutes(app, context);
  registerFrontDeskRoutes(app, context);
  registerBillRoutes(app, context);
  registerHousekeepingRoutes(app, context);
  registerFoundItemRoutes(app, context);
  registerMinibarRoutes(app, context);
  registerGuestRoutes(app, context);
};
