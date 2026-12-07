import {
  type Article,
  type ArticleReferenceError,
  createArticle,
  deactivateArticle,
  findArticleById,
  listArticles,
  reactivateArticle,
  updateArticle,
} from '@bi/catalog';
import { isOk, match } from '@bi/core';
import { withTenantTx } from '@bi/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { encodeCursor } from '../../cursors.js';
import { guardedBusinessUnit } from '../../lib/module-guard.js';
import { bigintToSafeNumber } from '../../serialize/bigint.js';
import {
  type ArticleBodyError,
  parseArticleIdPathParam,
  parseCreateArticleBody,
  parseListArticlesQuery,
  parseUpdateArticleBody,
} from '../../validation/catalog/articles.js';
import { parseLifecycleBody } from '../../validation/lifecycle.js';
import { replyWithUnitError } from './article-groups.js';
import { CATALOG_BASE_PATH, type CatalogRouteContext } from './context.js';

/**
 * Article routes of the catalog:
 *
 *   GET   .../catalog/articles              by name; articleGroupId,
 *                                           includeInactive
 *   GET   .../catalog/articles/:id
 *   POST  .../catalog/articles
 *   PATCH .../catalog/articles/:id          name, articleGroupId, price,
 *                                           taxClassId, sortOrder, metadata
 *   POST  .../catalog/articles/:id/deactivate
 *   POST  .../catalog/articles/:id/reactivate
 *
 * A price is `{ "amount": 250, "currency": "EUR" }`: integer minor
 * units for one piece, tax included.
 *
 * Status codes, after the guard's own 400 / 404 / 403:
 *   400 - malformed body, query, id or cursor
 *   404 - no such article in this business unit; also a group that is
 *         not in this unit, or a tax class that is not in the unit's
 *         company
 *   409 - name already used in the unit; article, group or tax class
 *         inactive; or the business unit itself is inactive
 */
const BASE = `${CATALOG_BASE_PATH}/articles`;

export function registerArticleRoutes(app: FastifyInstance, ctx: CatalogRouteContext): void {
  const preHandler = ctx.guard;

  app.get(BASE, { preHandler }, async (request, reply) => {
    const parsed = parseListArticlesQuery(request.query);
    if (!isOk(parsed)) {
      const e = parsed.error;
      switch (e.kind) {
        case 'InvalidQuery':
          return reply.code(400).send({ error: 'invalid_query', issues: e.issues });
        case 'InvalidArticleGroupId':
          return reply.code(400).send({ error: 'invalid_article_group_id', details: e.details });
        case 'InvalidCursor':
          return reply.code(400).send({ error: 'invalid_cursor', details: e.details });
      }
    }
    const unit = guardedBusinessUnit(request);
    const { filters, cursor, limit } = parsed.value;

    const page = await withTenantTx(ctx.userDb, (tx) =>
      listArticles(tx, unit.id, filters, cursor, limit),
    );
    return reply.code(200).send({
      articles: page.articles.map(serializeArticle),
      nextCursor: page.nextCursor === null ? null : encodeCursor(page.nextCursor),
    });
  });

  app.get(`${BASE}/:id`, { preHandler }, async (request, reply) => {
    const path = parseArticleIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadId(reply, path);
    const unit = guardedBusinessUnit(request);

    const article = await withTenantTx(ctx.userDb, (tx) => findArticleById(tx, unit.id, path.id));
    if (article === null) {
      return reply.code(404).send({ error: 'article_not_found' });
    }
    return reply.code(200).send(serializeArticle(article));
  });

  app.post(BASE, { preHandler }, async (request, reply) => {
    const body = parseCreateArticleBody(request.body);
    if (!isOk(body)) return replyWithBodyError(reply, body.error);
    const unit = guardedBusinessUnit(request);

    const result = await createArticle(ctx.userDb, ctx.deps, {
      businessUnitId: unit.id,
      ...body.value,
    });
    return match(result, {
      ok: (article) => reply.code(201).send(serializeArticle(article)),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessUnitNotFound':
          case 'BusinessUnitInactive':
            return replyWithUnitError(reply, e);
          case 'ArticleNameAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
          default:
            return replyWithReferenceError(reply, e);
        }
      },
    });
  });

  app.patch(`${BASE}/:id`, { preHandler }, async (request, reply) => {
    const path = parseArticleIdPathParam(request.params);
    if (path.kind !== 'ok') return replyWithBadId(reply, path);
    const body = parseUpdateArticleBody(request.body);
    if (!isOk(body)) return replyWithBodyError(reply, body.error);
    const unit = guardedBusinessUnit(request);

    const result = await updateArticle(ctx.userDb, ctx.deps, unit.id, path.id, body.value);
    return match(result, {
      ok: (article) => reply.code(200).send(serializeArticle(article)),
      err: (e) => {
        switch (e.kind) {
          case 'BusinessUnitNotFound':
          case 'BusinessUnitInactive':
            return replyWithUnitError(reply, e);
          case 'ArticleNotFound':
            return reply.code(404).send({ error: 'article_not_found', ...e });
          case 'CannotUpdateInactiveArticle':
          case 'ArticleNameAlreadyExists':
            return reply.code(409).send({ error: e.kind, ...e });
          default:
            return replyWithReferenceError(reply, e);
        }
      },
    });
  });

  for (const [action, service] of [
    ['deactivate', deactivateArticle],
    ['reactivate', reactivateArticle],
  ] as const) {
    app.post(`${BASE}/:id/${action}`, { preHandler }, async (request, reply) => {
      const path = parseArticleIdPathParam(request.params);
      if (path.kind !== 'ok') return replyWithBadId(reply, path);
      const body = parseLifecycleBody(request.body);
      if (!isOk(body)) {
        return reply.code(400).send({ error: 'invalid_body', issues: body.error.issues });
      }
      const unit = guardedBusinessUnit(request);

      const result = await service(ctx.userDb, ctx.deps, unit.id, path.id, body.value.reason);
      return match(result, {
        ok: (article) => reply.code(200).send(serializeArticle(article)),
        err: (e) => {
          switch (e.kind) {
            case 'BusinessUnitNotFound':
            case 'BusinessUnitInactive':
              return replyWithUnitError(reply, e);
            case 'ArticleNotFound':
              return reply.code(404).send({ error: 'article_not_found', ...e });
          }
        },
      });
    });
  }
}

function replyWithBadId(
  reply: FastifyReply,
  path: Exclude<ReturnType<typeof parseArticleIdPathParam>, { kind: 'ok' }>,
): FastifyReply {
  if (path.kind === 'invalid_path_param') {
    return reply.code(400).send({ error: 'invalid_path_param' });
  }
  return reply.code(400).send({ error: 'invalid_article_id', details: path.details });
}

function replyWithBodyError(reply: FastifyReply, e: ArticleBodyError): FastifyReply {
  switch (e.kind) {
    case 'InvalidBody':
      return reply.code(400).send({ error: 'invalid_body', issues: e.issues });
    case 'InvalidArticleGroupId':
      return reply.code(400).send({ error: 'invalid_article_group_id', details: e.details });
    case 'InvalidTaxClassId':
      return reply.code(400).send({ error: 'invalid_tax_class_id', details: e.details });
  }
}

/** What can be wrong with the group, tax class or price an article points at. */
function replyWithReferenceError(reply: FastifyReply, e: ArticleReferenceError): FastifyReply {
  switch (e.kind) {
    case 'ArticleGroupNotFound':
      return reply.code(404).send({ error: 'article_group_not_found', ...e });
    case 'TaxClassNotFound':
      return reply.code(404).send({ error: 'tax_class_not_found', ...e });
    case 'ArticleGroupInactive':
    case 'TaxClassInactive':
      return reply.code(409).send({ error: e.kind, ...e });
    case 'NegativePrice':
      // The request schema already refuses a negative amount; this is
      // for completeness. Money holds a bigint, so it is not spread.
      return reply.code(400).send({ error: e.kind });
  }
}

function serializeArticle(article: Article): Record<string, unknown> {
  return {
    id: article.id,
    tenantId: article.tenantId,
    businessUnitId: article.businessUnitId,
    legalEntityId: article.legalEntityId,
    articleGroupId: article.articleGroupId,
    name: article.name,
    // For one piece, tax included; integer minor units.
    price: {
      amount: bigintToSafeNumber(article.price.amount, 'price.amount'),
      currency: article.price.currency,
    },
    taxClassId: article.taxClassId,
    sortOrder: article.sortOrder,
    metadata: article.metadata,
    isActive: article.isActive,
    deactivatedAt: article.deactivatedAt === null ? null : article.deactivatedAt.toISOString(),
    createdAt: article.createdAt.toISOString(),
    updatedAt: article.updatedAt.toISOString(),
  };
}
