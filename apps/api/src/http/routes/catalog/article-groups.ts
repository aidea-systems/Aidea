import {
  type ArticleGroup,
  type BusinessUnitGateError,
  createArticleGroup,
  deactivateArticleGroup,
  findArticleGroupById,
  listArticleGroups,
  reactivateArticleGroup,
  updateArticleGroup,
} from '@bi/catalog';
import { isOk, match } from '@bi/core';
import { withTenantTx } from '@bi/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { encodeCursor } from '../../cursors.js';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import {
  parseArticleGroupIdPathParam,
  parseCreateArticleGroupBody,
  parseListArticleGroupsQuery,
  parseUpdateArticleGroupBody,
} from '../../validation/catalog/article-groups.js';
import { parseLifecycleBody } from '../../validation/lifecycle.js';
import { CATALOG_BASE_PATH, type CatalogRouteContext } from './context.js';

/**
 * Article-group routes of the catalog:
 *
 *   GET   .../catalog/article-groups              by name; includeInactive
 *   GET   .../catalog/article-groups/:id
 *   POST  .../catalog/article-groups
 *   PATCH .../catalog/article-groups/:id          name, sortOrder, metadata
 *   POST  .../catalog/article-groups/:id/deactivate
 *   POST  .../catalog/article-groups/:id/reactivate
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body, query, id or cursor
 *   404 - no such group in this business unit
 *   409 - name already used in the unit, group inactive, or the
 *         business unit itself is inactive (its catalog is read-only)
 */
const BASE = `${CATALOG_BASE_PATH}/article-groups`;

export function registerArticleGroupRoutes(app: FastifyInstance, ctx: CatalogRouteContext): void {
  const preHandler = ctx.guard;

  app.get(BASE, { preHandler }, async (request, reply) => {
    const parsed = parseListArticleGroupsQuery(request.query);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidQuery':
          return reply.code(400).send({ error: 'invalid_query', issues: e.issues });
        case 'InvalidCursor':
          return reply.code(400).send({ error: 'invalid_cursor', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(ctx.userDb, (tx) =>
      listArticleGroups(tx, unit.id, filters, cursor, limit),
    );
    return reply.code(200).send({
      articleGroups: page.articleGroups.map(serializeArticleGroup),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get(`${BASE}/:id`, { preHandler }, async (request, reply) => {
    const path = parseArticleGroupIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadId(reply, path);
    const unit = guardedBusinessUnit(request);

    const group = await withTenantTx(ctx.userDb, (tx) =>
      findArticleGroupById(tx, unit.id, path.id),
    );
    if (group === null) {
      return reply.code(404).send({ error: 'article_group_not_found' });
    }
    return reply.code(200).send(serializeArticleGroup(group));
  });

  app.post(BASE, { preHandler }, async (request, reply) => {
    const body = parseCreateArticleGroupBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);

    const result = await createArticleGroup(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      ...body.value,
    });
    return match(result, {
      ok: (group) => reply.code(201).send(serializeArticleGroup(group)),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessUnitNotFound':
          case 'BusinessUnitInactive':
            return replyWithUnitError(reply, e);
          case 'ArticleGroupNameAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  app.patch(`${BASE}/:id`, { preHandler }, async (request, reply) => {
    const path = parseArticleGroupIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadId(reply, path);
    const body = parseUpdateArticleGroupBody(request.body);
    if (!isOk(body)) {
      return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
    }
    const unit = guardedBusinessUnit(request);

    const result = await updateArticleGroup(ctx.userDb, ctx.deps, unit.id, path.id, body.value);
    return match(result, {
      ok: (group) => reply.code(200).send(serializeArticleGroup(group)),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessUnitNotFound':
          case 'BusinessUnitInactive':
            return replyWithUnitError(reply, e);
          case 'ArticleGroupNotFound':
            return reply.code(404).send({ error: 'article_group_not_found', ...e });
          case 'CannotUpdateInactiveArticleGroup':
          case 'ArticleGroupNameAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
        }
      },
    });
  });

  for (const [action, service] of [
    ['deactivate', deactivateArticleGroup],
    ['reactivate', reactivateArticleGroup],
  ] as const) {
    app.post(`${BASE}/:id/${action}`, { preHandler }, async (request, reply) => {
      const path = parseArticleGroupIdPathParam(request.params);
      if (path.kind !== 'ok') return replyWithBadId(reply, path);
      const body = parseLifecycleBody(request.body);
      if (!isOk(body)) {
        return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
      }
      const unit = guardedBusinessUnit(request);

      const result = await service(ctx.userDb, ctx.deps, unit.id, path.id, body.value.reason);
      return match(result, {
        ok: (group) => reply.code(200).send(serializeArticleGroup(group)),
        err: (e) => {
          switch (e.kind) {
            case 'BusinessUnitNotFound':
            case 'BusinessUnitInactive':
              return replyWithUnitError(reply, e);
            case 'ArticleGroupNotFound':
              return reply.code(404).send({ error: 'article_group_not_found', ...e });
          }
        },
      });
    });
  }
}

function replyWithBadId(
  reply: FastifyReply,
  path: Exclude<ReturnType<typeof parseArticleGroupIdPathParam>, { kind: 'ok' }>,
): FastifyReply {
  if (path.kind === 'invalid_path_param') {
    return reply.code(400).send({ error: 'invalid_path_param' });
  }
  return reply.code(400).send({ error: 'invalid_article_group_id', details: path.details });
}

/**
 * The business-unit errors a catalog service can still return after the
 * guard has passed: the unit vanished in between (it cannot, units are
 * never deleted, so this is for completeness), or it is inactive.
 * Exported for the article routes.
 */
export function replyWithUnitError(reply: FastifyReply, e: BusinessUnitGateError): FastifyReply {
  switch (e.kind) {
    case 'BusinessUnitNotFound':
      return reply.code(404).send({ error: 'business_unit_not_found', ...e });
    case 'BusinessUnitInactive':
      return reply.code(409).send({ error: e.kind, ...e });
  }
}

function serializeArticleGroup(group: ArticleGroup): Record<string, unknown> {
  return {
    id: group.id,
    tenantId: group.tenantId,
    businessUnitId: group.businessUnitId,
    name: group.name,
    sortOrder: group.sortOrder,
    metadata: group.metadata,
    isActive: group.isActive,
    deactivatedAt: group.deactivatedAt === null ? null : group.deactivatedAt.toISOString(),
    createdAt: group.createdAt.toISOString(),
    updatedAt: group.updatedAt.toISOString(),
  };
}
