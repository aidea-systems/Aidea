import type { Database } from '@bi/db';
import type { BusinessUnitGateError, TillDeps } from '@bi/till';
import type { FastifyReply, preHandlerAsyncHookHandler } from 'fastify';

/**
 * What the till's route files share. Kept in its own file, with no
 * imports from the other route files, so that `till.ts` can import them
 * and they can import this without a cycle: `BASE` paths are computed
 * when a route file loads, and a cycle would read this constant before
 * it exists.
 */
export const TILL_BASE_PATH = '/v1/business-units/:unitId/till';

/** Handed to each route file by the plugin in `till.ts`. */
export type TillRouteContext = {
  userDb: Database;
  deps: TillDeps;
  /** The `preHandler` every till route carries. */
  guard: preHandlerAsyncHookHandler;
};

/**
 * The guard has already answered 404 for a unit that does not exist, so
 * `BusinessUnitNotFound` here means it vanished in between; an inactive
 * unit is the case that actually reaches a handler.
 */
export function replyWithUnitError(reply: FastifyReply, e: BusinessUnitGateError): FastifyReply {
  switch (e.kind) {
    case 'BusinessUnitNotFound':
      return reply.code(404).send({ error: 'business_unit_not_found', ...e });
    case 'BusinessUnitInactive':
      return reply.code(409).send({ error: e.kind, ...e });
  }
}
