import type { Database } from '@bi/db';
import type { BusinessUnitGateError, TableServiceDeps } from '@bi/table-service';
import type { FastifyReply, preHandlerAsyncHookHandler } from 'fastify';

/**
 * What the table-service route files share. Kept in its own file, with
 * no imports from the other route files, so that `table-service.ts` can
 * import them and they can import this without a cycle: `BASE` paths
 * are computed when a route file loads, and a cycle would read this
 * constant before it exists.
 */
export const TABLE_SERVICE_BASE_PATH = '/v1/business-units/:unitId/table-service';

/** Handed to each route file by the plugin in `table-service.ts`. */
export type TableServiceRouteContext = {
  userDb: Database;
  deps: TableServiceDeps;
  /** The `preHandler` every table-service route carries. */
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

/** A path id that is malformed: 400, naming the entity. */
export function replyWithBadId(
  reply: FastifyReply,
  entity: string,
  path: { kind: 'invalid_path_param' } | { kind: 'invalid_id'; details: unknown },
): FastifyReply {
  if (path.kind === 'invalid_path_param') {
    return reply.code(400).send({ error: 'invalid_path_param' });
  }
  return reply.code(400).send({ error: `invalid_${entity}_id`, details: path.details });
}
