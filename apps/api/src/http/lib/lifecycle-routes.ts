import { type InvalidIdError, type Result, isOk, match } from '@bi/core';
import type { Database } from '@bi/financial';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseLifecycleBody } from '../validation/lifecycle.js';

/**
 * Generic factory for POST /:basePath/:id/deactivate and
 * POST /:basePath/:id/reactivate handlers.
 *
 * Used by routes that follow the ADR 0013 lifecycle convention: optional
 * `reason` body, idempotent transitions, error mapping that's largely
 * uniform but allows entity-specific 409 cases (e.g.,
 * `CannotDeactivateSelfParty`) via per-call-site error mappers.
 *
 * The Zod path-shape pass below intentionally duplicates the one in
 * `parsePartyIdPathParam` / `parseAccountIdPathParam` (in the entity's
 * validation/*.ts module). Those wrappers stay because they're used by
 * non-lifecycle routes too. If a future change requires (e.g.) trimming
 * the path id before parsing, the change must be applied to BOTH places
 * intentionally, not in just one. The two are isomorphic by inspection
 * today; divergence would be a regression.
 */
interface LifecycleRoutesOptions<Id, Entity, Serialized, DeactErr, ReactErr> {
  /** Base path including version, e.g. '/v1/parties'. The helper appends '/:id/deactivate' and '/:id/reactivate'. */
  basePath: string;
  /** Used to construct error names: `invalid_${entityName}_id`. 404/409 names come from mapDeactivateError / mapReactivateError per-variant. */
  entityName: string;
  parseId: (input: string) => Result<Id, InvalidIdError>;
  deactivate: (db: Database, id: Id, reason?: string) => Promise<Result<Entity, DeactErr>>;
  reactivate: (db: Database, id: Id, reason?: string) => Promise<Result<Entity, ReactErr>>;
  serialize: (entity: Entity) => Serialized;
  /** Maps each variant to status + body. Isolates entity-specific 409s (e.g. CannotDeactivateSelfParty) to the entity's own module. */
  mapDeactivateError: (error: DeactErr) => { status: number; body: object };
  mapReactivateError: (error: ReactErr) => { status: number; body: object };
}

const idPathShape = z.object({ id: z.string() });

export function registerLifecycleRoutes<Id, Entity, Serialized, DeactErr, ReactErr>(
  app: FastifyInstance,
  db: Database,
  opts: LifecycleRoutesOptions<Id, Entity, Serialized, DeactErr, ReactErr>,
): void {
  const invalidIdErrorName = `invalid_${opts.entityName}_id`;

  app.post(`${opts.basePath}/:id/deactivate`, async (request, reply) => {
    const shape = idPathShape.safeParse(request.params);
    if (!shape.success) {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    const idResult = opts.parseId(shape.data.id);
    if (!isOk(idResult)) {
      return reply.code(400).send({ error: invalidIdErrorName, details: idResult.error });
    }
    const body = parseLifecycleBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const result = await opts.deactivate(db, idResult.value, body.value.reason);
    return match(result, {
      ok: (entity) => reply.code(200).send(opts.serialize(entity)),
      err: (error) => {
        const mapped = opts.mapDeactivateError(error);
        return reply.code(mapped.status).send(mapped.body);
      },
    });
  });

  app.post(`${opts.basePath}/:id/reactivate`, async (request, reply) => {
    const shape = idPathShape.safeParse(request.params);
    if (!shape.success) {
      return reply.code(400).send({ error: 'invalid_path_param' });
    }
    const idResult = opts.parseId(shape.data.id);
    if (!isOk(idResult)) {
      return reply.code(400).send({ error: invalidIdErrorName, details: idResult.error });
    }
    const body = parseLifecycleBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const result = await opts.reactivate(db, idResult.value, body.value.reason);
    return match(result, {
      ok: (entity) => reply.code(200).send(opts.serialize(entity)),
      err: (error) => {
        const mapped = opts.mapReactivateError(error);
        return reply.code(mapped.status).send(mapped.body);
      },
    });
  });
}
