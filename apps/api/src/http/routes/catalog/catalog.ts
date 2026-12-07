import type { ArticleDeps } from '@bi/catalog';
import type { Database } from '@bi/db';
import type { ModuleSwitchDeps } from '@bi/org';
import type { FastifyPluginAsync } from 'fastify';
import { registerModuleGuard } from '../../lib/module-guard.js';
import { registerArticleGroupRoutes } from './article-groups.js';
import { registerArticleRoutes } from './articles.js';
import type { CatalogRouteContext } from './context.js';

/**
 * The catalog module's routes. See docs/modules/catalog.md.
 *
 * Everything sits under `/v1/business-units/:unitId/catalog/` and behind
 * the module guard for `catalog` (ADR 0018), so before any handler here
 * runs the business unit exists in the caller's tenant and the module is
 * switched on for it. This is the first switchable module, and so the
 * first real use of the guard.
 *
 * The handlers take the business unit from the guard, never from a
 * request body, and pass its id to every service call. A group or an
 * article of another unit is therefore simply not found under this
 * unit's path.
 */
export interface CatalogRoutesOptions {
  userDb: Database;
  /** The module registry, for the guard. */
  guardDeps: ModuleSwitchDeps;
  /** What the catalog needs from `org` and `financial`, wired by the composition root. */
  deps: ArticleDeps;
}

export const catalogRoutes: FastifyPluginAsync<CatalogRoutesOptions> = async (app, opts) => {
  const makeGuard = registerModuleGuard(app, { userDb: opts.userDb, deps: opts.guardDeps });
  const context: CatalogRouteContext = {
    userDb: opts.userDb,
    deps: opts.deps,
    guard: makeGuard('catalog'),
  };
  registerArticleGroupRoutes(app, context);
  registerArticleRoutes(app, context);
};
