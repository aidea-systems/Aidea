import { isOk, parseBusinessUnitId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { type BusinessUnit, type ModuleSwitchDeps, checkModuleAccess } from '@bi/org';
import type { FastifyInstance, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';

declare module 'fastify' {
  interface FastifyRequest {
    /**
     * The business unit a guarded route is running for. Set by the module
     * guard; `null` on routes that are not guarded.
     */
    businessUnit: BusinessUnit | null;
  }
}

export interface ModuleGuardOptions {
  userDb: Database;
  deps: ModuleSwitchDeps;
}

/**
 * The API's enforcement of the per-business-unit module switches
 * (ADR 0018). See "The module guard" in docs/modules/org.md.
 *
 * Call once in the Fastify scope that holds a switchable module's routes;
 * it returns a function that makes the `preHandler` for a module key:
 *
 *   const guard = registerModuleGuard(app, { userDb, deps });
 *   app.get('/v1/business-units/:unitId/till/shifts',
 *     { preHandler: guard('till') }, handler);
 *
 * Guarded routes must name the business unit in a `:unitId` path
 * parameter. Before the handler runs the guard answers:
 *   400 - `:unitId` is missing or not a UUID
 *   404 - no such business unit in the caller's tenant
 *   403 - the module is off for that business unit
 * and otherwise sets `request.businessUnit`.
 *
 * The check runs in its own short transaction ahead of the handler's, so
 * a switch flipped in between is not seen until the next request.
 *
 * Asking for a guard on a key that is not a registered module throws
 * while routes are being registered, not on a request.
 */
export function registerModuleGuard(
  app: FastifyInstance,
  opts: ModuleGuardOptions,
): (moduleKey: string) => preHandlerAsyncHookHandler {
  if (!app.hasRequestDecorator('businessUnit')) {
    app.decorateRequest('businessUnit', null);
  }

  return (moduleKey) => {
    if (opts.deps.modules.get(moduleKey) === undefined) {
      throw new Error(`registerModuleGuard: "${moduleKey}" is not a registered module`);
    }

    return async (request, reply) => {
      const shape = z.object({ unitId: z.string() }).safeParse(request.params);
      if (!shape.success) {
        return reply.code(400).send({ error: 'invalid_path_param' });
      }
      const idResult = parseBusinessUnitId(shape.data.unitId);
      if (!isOk(idResult)) {
        return reply.code(400).send({ error: 'invalid_business_unit_id', details: idResult.error });
      }

      const access = await withTenantTx(opts.userDb, (tx) =>
        checkModuleAccess(tx, opts.deps, idResult.value, moduleKey),
      );
      if (!isOk(access)) {
        switch (access.error.kind) {
          case 'BusinessUnitNotFound':
            return reply.code(404).send({ error: 'business_unit_not_found', ...access.error });
          case 'ModuleNotEnabled':
            return reply.code(403).send({ error: 'module_not_enabled', ...access.error });
        }
      }
      request.businessUnit = access.value;
    };
  };
}

/**
 * The business unit a guarded route is running for. For handlers behind
 * the module guard, which has already loaded it. Throws if the route is
 * not guarded: that is a wiring mistake, not something a request can
 * cause.
 */
export function guardedBusinessUnit(request: FastifyRequest): BusinessUnit {
  if (request.businessUnit === null) {
    throw new Error('guardedBusinessUnit: this route is not behind the module guard');
  }
  return request.businessUnit;
}
