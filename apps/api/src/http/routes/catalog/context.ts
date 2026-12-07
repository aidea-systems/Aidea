import type { ArticleDeps } from '@bi/catalog';
import type { Database } from '@bi/db';
import type { preHandlerAsyncHookHandler } from 'fastify';

/**
 * What the catalog's route files share. Kept in its own file, with no
 * imports from the other route files, so that `catalog.ts` can import
 * them and they can import this without a cycle: `BASE` paths are
 * computed when a route file loads, and a cycle would read this
 * constant before it exists.
 */
export const CATALOG_BASE_PATH = '/v1/business-units/:unitId/catalog';

/** Handed to each route file by the plugin in `catalog.ts`. */
export type CatalogRouteContext = {
  userDb: Database;
  deps: ArticleDeps;
  /** The `preHandler` every catalog route carries. */
  guard: preHandlerAsyncHookHandler;
};
