import type { Database } from '@bi/db';
import type { ModuleSwitchDeps } from '@bi/org';
import type { TableServiceDeps } from '@bi/table-service';
import type { FastifyPluginAsync } from 'fastify';
import { registerModuleGuard } from '../../lib/module-guard.js';
import type { TableServiceRouteContext } from './context.js';
import { registerFloorRoutes } from './floor.js';
import { registerTabRoutes } from './tabs.js';

/**
 * The table-service module's routes. See docs/modules/table-service.md
 * and ADR 0023.
 *
 * Everything sits under `/v1/business-units/:unitId/table-service/` and
 * behind the module guard for `table-service` (ADR 0018), so before any
 * handler here runs the business unit exists in the caller's tenant and
 * the module is switched on for it. Switched off, every route answers
 * `403 module_not_enabled`, reads included; tables and tabs stay.
 *
 * The handlers take the business unit from the guard, never from a
 * request body.
 */
export interface TableServiceRoutesOptions {
  userDb: Database;
  /** The module registry, for the guard. */
  guardDeps: ModuleSwitchDeps;
  /**
   * What table service needs from `catalog` and `org`, the till's
   * `ReceiptIssuing` and the clock, wired by the composition root.
   */
  deps: TableServiceDeps;
}

export const tableServiceRoutes: FastifyPluginAsync<TableServiceRoutesOptions> = async (
  app,
  opts,
) => {
  const makeGuard = registerModuleGuard(app, { userDb: opts.userDb, deps: opts.guardDeps });
  const context: TableServiceRouteContext = {
    userDb: opts.userDb,
    deps: opts.deps,
    guard: makeGuard('table-service'),
  };
  registerFloorRoutes(app, context);
  registerTabRoutes(app, context);
};
