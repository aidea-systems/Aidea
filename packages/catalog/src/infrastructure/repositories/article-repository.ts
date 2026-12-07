import type {
  ArticleGroupId,
  ArticleId,
  BusinessUnitId,
  LegalEntityId,
  Money,
  TaxClassId,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, eq, sql } from 'drizzle-orm';
import { type Article, rowToArticle } from '../../domain/article.js';
import { articles } from '../db/tables/articles.js';
import { MAX_LIST_LIMIT } from './article-group-repository.js';

export type ArticleInsertData = {
  tenantId: string;
  businessUnitId: BusinessUnitId;
  legalEntityId: LegalEntityId;
  articleGroupId: ArticleGroupId;
  name: string;
  price: Money;
  taxClassId: TaxClassId;
  sortOrder: number;
  metadata: Record<string, unknown>;
};

/**
 * Insert an Article row; the database generates the id. Throws on
 * `articles_unit_name_unique`, which the service translates. The three
 * composite foreign keys are pre-checked by the service; if one fires, a
 * row vanished in between and the error propagates.
 */
export async function insertArticle(tx: TenantTx, data: ArticleInsertData): Promise<Article> {
  const inserted = await tx
    .insert(articles)
    .values({
      tenantId: data.tenantId,
      businessUnitId: data.businessUnitId,
      legalEntityId: data.legalEntityId,
      articleGroupId: data.articleGroupId,
      name: data.name,
      priceAmount: data.price.amount,
      priceCurrency: data.price.currency,
      taxClassId: data.taxClassId,
      sortOrder: data.sortOrder,
      metadata: data.metadata,
    })
    .returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertArticle: returning() yielded no row');
  }
  return rowToArticle(row);
}

/**
 * The article with this id **in this business unit**, active or not. An
 * article of another business unit is not found.
 */
export async function findArticleById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: ArticleId,
): Promise<Article | null> {
  const rows = await tx
    .select()
    .from(articles)
    .where(and(eq(articles.id, id), eq(articles.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToArticle(row) : null;
}

export type UpdatableArticleRowFields = {
  name?: string;
  articleGroupId?: ArticleGroupId;
  price?: Money;
  taxClassId?: TaxClassId;
  sortOrder?: number;
  metadata?: Record<string, unknown>;
};

/** Partial update over the mutable fields (ADR 0013). Empty input issues no UPDATE. */
export async function updateArticleFields(
  tx: TenantTx,
  id: ArticleId,
  fields: UpdatableArticleRowFields,
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (fields.name !== undefined) set.name = fields.name;
  if (fields.articleGroupId !== undefined) set.articleGroupId = fields.articleGroupId;
  if (fields.price !== undefined) {
    set.priceAmount = fields.price.amount;
    set.priceCurrency = fields.price.currency;
  }
  if (fields.taxClassId !== undefined) set.taxClassId = fields.taxClassId;
  if (fields.sortOrder !== undefined) set.sortOrder = fields.sortOrder;
  if (fields.metadata !== undefined) set.metadata = fields.metadata;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;

  await tx.update(articles).set(set).where(eq(articles.id, id));
}

/**
 * Move the lifecycle state and replace `metadata` in one UPDATE.
 * `isActive: null` leaves the state alone and only records `metadata`.
 */
export async function writeArticleLifecycle(
  tx: TenantTx,
  id: ArticleId,
  isActive: boolean | null,
  metadata: Record<string, unknown>,
): Promise<void> {
  const set: Record<string, unknown> = { metadata, updatedAt: sql`now()` };
  if (isActive !== null) {
    set.isActive = isActive;
    set.deactivatedAt = isActive ? null : sql`now()`;
  }
  await tx.update(articles).set(set).where(eq(articles.id, id));
}

export function isArticleNameUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'articles_unit_name_unique';
}

// ---------------------------------------------------------------------------
// Listing.
// ---------------------------------------------------------------------------

export type ArticleListFilters = {
  articleGroupId?: ArticleGroupId;
  includeInactive?: boolean;
};

export type ArticleCursor = {
  name: string;
  id: ArticleId;
};

export type ArticlePage = {
  articles: readonly Article[];
  nextCursor: ArticleCursor | null;
};

/**
 * The articles of one business unit, forward-paginated per ADR 0014 and
 * ordered by `(name, id)`. Inactive articles are left out unless
 * `includeInactive` is set. No search filter yet: a venue's price list
 * is a few hundred rows, which a client can filter itself.
 */
export async function listArticles(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  filters: ArticleListFilters,
  cursor: ArticleCursor | null,
  limit: number,
): Promise<ArticlePage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listArticles: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [eq(articles.businessUnitId, businessUnitId)];
  if (filters.articleGroupId !== undefined) {
    conditions.push(eq(articles.articleGroupId, filters.articleGroupId));
  }
  if (!filters.includeInactive) {
    conditions.push(eq(articles.isActive, true));
  }
  if (cursor !== null) {
    conditions.push(sql`(${articles.name}, ${articles.id}) > (${cursor.name}, ${cursor.id})`);
  }

  const rows = await tx
    .select()
    .from(articles)
    .where(and(...conditions))
    .orderBy(articles.name, articles.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToArticle);

  const lastRow = pageRows[pageRows.length - 1];
  if (!hasMore || !lastRow) {
    return { articles: hydrated, nextCursor: null };
  }
  return { articles: hydrated, nextCursor: { name: lastRow.name, id: lastRow.id } };
}
