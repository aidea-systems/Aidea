import type { Database } from '@bi/db';
import type { ModuleSwitchDeps } from '@bi/org';
import type { TillDeps } from '@bi/till';
import type { FastifyPluginAsync } from 'fastify';
import { registerModuleGuard } from '../../lib/module-guard.js';
import { registerArticleSalesRoutes } from './article-sales.js';
import { registerCashMovementRoutes } from './cash-movements.js';
import type { TillRouteContext } from './context.js';
import { registerReceiptRoutes } from './receipts.js';
import { registerTillRegisterRoutes } from './registers.js';
import { registerSalesRoutes } from './sales.js';
import { registerTillSettingsRoutes } from './settings.js';
import { registerTillShiftRoutes } from './shifts.js';
import { registerTradingDayRoutes } from './trading-day.js';

/**
 * The till module's routes. See docs/modules/till.md and ADR 0022.
 *
 * Everything sits under `/v1/business-units/:unitId/till/` and behind
 * the module guard for `till` (ADR 0018), so before any handler here
 * runs the business unit exists in the caller's tenant and the module is
 * switched on for it. Switched off, every route answers
 * `403 module_not_enabled`, reads included; receipts and their ledger
 * entries stay.
 *
 * The handlers take the business unit from the guard, never from a
 * request body.
 */
export interface TillRoutesOptions {
  userDb: Database;
  /** The module registry, for the guard. */
  guardDeps: ModuleSwitchDeps;
  /**
   * What the till needs from `catalog`, `org` and `financial`, the
   * fiscalization port and the clock, wired by the composition root.
   */
  deps: TillDeps;
}

export const tillRoutes: FastifyPluginAsync<TillRoutesOptions> = async (app, opts) => {
  const makeGuard = registerModuleGuard(app, { userDb: opts.userDb, deps: opts.guardDeps });
  const context: TillRouteContext = {
    userDb: opts.userDb,
    deps: opts.deps,
    guard: makeGuard('till'),
  };
  registerTillSettingsRoutes(app, context);
  registerTillRegisterRoutes(app, context);
  registerTillShiftRoutes(app, context);
  registerCashMovementRoutes(app, context);
  registerReceiptRoutes(app, context);
  registerTradingDayRoutes(app, context);
  registerArticleSalesRoutes(app, context);
  registerSalesRoutes(app, context);
};
