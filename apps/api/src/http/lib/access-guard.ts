import { getCurrentTenantContext, isOk, parseBusinessUnitId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import { findBusinessUnitById, listStandingGrantsOfUser } from '@bi/org';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  type CallerAccess,
  mayAnywhere,
  mayAtGroup,
  mayAtUnit,
  ownerOfEverything,
} from '../../access.js';
import { isDevAuthBypassOn } from '../auth/dev-bypass.js';
import type { RouteAccess } from '../route-access.js';

declare module 'fastify' {
  interface FastifyRequest {
    /**
     * What the caller holds: their standing grants, read by the access
     * check before the handler runs. `null` outside the authenticated
     * scope.
     */
    access: CallerAccess | null;
  }
}

export interface AccessGuardOptions {
  userDb: Database;
  /** What each route asks, keyed `"METHOD /path"` as the route is registered. */
  routes: Readonly<Record<string, RouteAccess>>;
}

/** How a route is named in the table: its method and its path as registered, parameters unfilled. */
export const routeKey = (method: string, url: string): string => `${method} ${url}`;

/**
 * The API's enforcement of roles (ADR 0026). See "The access check" in
 * docs/modules/org.md.
 *
 * Call once on the scope that holds the authenticated routes, after the
 * auth plugin and before any route is registered. From then on:
 *
 *   - every route registered in the scope must have a line in `routes`,
 *     and every line must name a route. Otherwise `ready()` rejects with
 *     the list of both, and the process does not start. A route cannot
 *     be added without saying who may call it.
 *   - before each handler, and before the module guard, the caller's
 *     standing grants are read and the route's line is asked of them.
 *
 * What a line asks:
 *   `signed-in`  nothing more than a valid sign-in.
 *   `group`      the permission, held at the group itself.
 *   `anywhere`   the permission, held somewhere. The handler returns only
 *                what the caller reaches, using `callerAccess(request)`.
 *   `unit`       the permission, held by a grant that reaches the venue
 *                named in the path.
 *
 * Answers: `403 not_permitted` with the permission's name; for a route
 * asked at a venue also `400 invalid_business_unit_id` and
 * `404 business_unit_not_found`, in the module guard's shapes.
 *
 * A caller who holds the permission at the group needs no look at the
 * venue: such a grant reaches every venue there is. Their request goes
 * straight to the handler, which answers a malformed or unknown id as
 * it always has.
 *
 * Grants are read on every request, in one short transaction of their
 * own. Nothing about roles is in the sign-in token, so a role taken
 * back stops working at the next request.
 */
export function registerAccessGuard(app: FastifyInstance, opts: AccessGuardOptions): void {
  if (!app.hasRequestDecorator('access')) {
    app.decorateRequest('access', null);
  }

  const registered = new Set<string>();
  app.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      // Fastify adds a HEAD route beside every GET. It is asked what the GET is.
      if (method === 'HEAD') continue;
      registered.add(routeKey(method, route.url));
    }
  });

  app.addHook('onReady', async () => {
    const undeclared = [...registered].filter((key) => opts.routes[key] === undefined).sort();
    const unused = Object.keys(opts.routes)
      .filter((key) => !registered.has(key))
      .sort();
    if (undeclared.length > 0 || unused.length > 0) {
      throw new Error(
        [
          'The route access table (apps/api/src/http/route-access.ts) does not match the routes.',
          ...undeclared.map((key) => `  no line for route:  ${key}`),
          ...unused.map((key) => `  line names no route: ${key}`),
        ].join('\n'),
      );
    }
  });

  app.addHook('preHandler', async (request, reply) => {
    const url = request.routeOptions.url;
    // No route matched: the not-found answer follows, and there is nothing to ask.
    if (url === undefined) return;

    const method = request.method === 'HEAD' ? 'GET' : request.method;
    const asked = opts.routes[routeKey(method, url)];
    if (asked === undefined) {
      // Cannot happen once `ready()` has passed. Refuse, never allow.
      throw new Error(`access guard: no line for route ${routeKey(method, url)}`);
    }

    const { userId } = getCurrentTenantContext();
    const access: CallerAccess = isDevAuthBypassOn()
      ? ownerOfEverything()
      : { grants: await withTenantTx(opts.userDb, (tx) => listStandingGrantsOfUser(tx, userId)) };
    request.access = access;

    switch (asked.at) {
      case 'signed-in':
        return;
      case 'group':
        if (mayAtGroup(access, asked.permission)) return;
        return reply.code(403).send({ error: 'not_permitted', permission: asked.permission });
      case 'anywhere':
        if (mayAnywhere(access, asked.permission)) return;
        return reply.code(403).send({ error: 'not_permitted', permission: asked.permission });
      case 'unit': {
        if (mayAtGroup(access, asked.permission)) return;
        // Holding it nowhere is the common refusal; it needs no look at the venue.
        if (!mayAnywhere(access, asked.permission)) {
          return reply.code(403).send({ error: 'not_permitted', permission: asked.permission });
        }
        const raw = (request.params as Record<string, unknown> | undefined)?.[asked.param];
        if (typeof raw !== 'string') {
          return reply.code(400).send({ error: 'invalid_path_param' });
        }
        const id = parseBusinessUnitId(raw);
        if (!isOk(id)) {
          return reply.code(400).send({ error: 'invalid_business_unit_id', details: id.error });
        }
        const unit = await withTenantTx(opts.userDb, (tx) => findBusinessUnitById(tx, id.value));
        if (unit === null) {
          return reply
            .code(404)
            .send({ error: 'business_unit_not_found', kind: 'BusinessUnitNotFound', id: id.value });
        }
        if (mayAtUnit(access, asked.permission, unit)) return;
        return reply.code(403).send({ error: 'not_permitted', permission: asked.permission });
      }
    }
  });
}

/**
 * What the caller holds. For handlers of routes asked `anywhere`, which
 * cut their answer to what the caller reaches. Throws when the access
 * check has not run: that is a wiring mistake, not something a request
 * can cause.
 */
export function callerAccess(request: FastifyRequest): CallerAccess {
  if (request.access === null) {
    throw new Error('callerAccess: this route is not behind the access check');
  }
  return request.access;
}
