import {
  type ArticleGroupId,
  type ArticleId,
  type BusinessUnitId,
  type LegalEntityId,
  type Money,
  type TaxClassId,
  isOk,
  money,
  parseCurrency,
} from '@bi/core';
import type { articles } from '../infrastructure/db/tables/articles.js';

/**
 * Longest allowed article name. Paired with the DB CHECK
 * `articles_name_check` in migration 0000 (ADR 0012).
 */
export const ARTICLE_NAME_MAX_LENGTH = 120;

/**
 * Domain shape of an Article row: one thing a business unit sells. See
 * docs/modules/catalog.md.
 *
 * `price` is for one piece and includes tax. How it splits into net
 * amount and tax is the tax class's business (`splitTaxInclusive` in
 * `@bi/core`).
 *
 * `businessUnitId` and `legalEntityId` are create-only. `legalEntityId`
 * is always the business unit's legal entity and is never supplied by a
 * caller.
 */
export type Article = {
  readonly id: ArticleId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly legalEntityId: LegalEntityId;
  readonly articleGroupId: ArticleGroupId;
  readonly name: string;
  readonly price: Money;
  readonly taxClassId: TaxClassId;
  readonly sortOrder: number;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * The fields `updateArticle` may change (ADR 0013). `price` is replaced
 * as a whole `Money`; `metadata` replaces wholesale.
 */
export type UpdatableArticleFields = {
  name: string;
  articleGroupId: ArticleGroupId;
  price: Money;
  taxClassId: TaxClassId;
  sortOrder: number;
  metadata: Record<string, unknown>;
};

/**
 * Row to domain mapper. The currency column is text guarded by a DB
 * CHECK, so a value `parseCurrency` refuses is a broken invariant:
 * throw.
 */
export function rowToArticle(row: typeof articles.$inferSelect): Article {
  const currency = parseCurrency(row.priceCurrency);
  if (!isOk(currency)) {
    throw new Error(`articles.price_currency: invalid currency ${row.priceCurrency} on ${row.id}`);
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    legalEntityId: row.legalEntityId,
    articleGroupId: row.articleGroupId,
    name: row.name,
    price: money(row.priceAmount, currency.value),
    taxClassId: row.taxClassId,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
