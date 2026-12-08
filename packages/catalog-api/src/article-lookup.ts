import type { ArticleGroupId, ArticleId, BusinessUnitId, Money, TaxClassId } from '@bi/core';
import type { TenantTx } from '@bi/db';

/**
 * What a module that sells needs to know about an article: what it is
 * called, which group it is in, what one piece costs with tax included,
 * and which tax class says how that price splits.
 *
 * The seller copies what it needs onto its own document. An article's
 * name, group and price can change the next day; a receipt cannot.
 */
export type ArticleForSale = {
  readonly id: ArticleId;
  readonly businessUnitId: BusinessUnitId;
  readonly name: string;
  readonly articleGroupId: ArticleGroupId;
  readonly articleGroupName: string;
  /** For one piece, tax included. */
  readonly price: Money;
  readonly taxClassId: TaxClassId;
  readonly isActive: boolean;
};

/**
 * Read access to articles for modules that depend on `catalog`.
 *
 * The till uses this at a sale instead of reading the catalog's tables
 * (ADR 0018). The caller passes its own open tenant transaction, so the
 * lookup stays inside the caller's tenant under RLS.
 *
 * The implementation lives in `@bi/catalog` and is supplied by the
 * composition root.
 */
export type ArticleLookup = {
  /**
   * The articles with these ids **in this business unit**, in no
   * particular order. An id that names nothing, or an article of another
   * business unit, is simply absent from the answer; the caller compares
   * against what it asked for. Inactive articles are returned with
   * `isActive: false`; whether one may be sold is the caller's rule.
   */
  findArticles(
    tx: TenantTx,
    businessUnitId: BusinessUnitId,
    ids: readonly ArticleId[],
  ): Promise<readonly ArticleForSale[]>;
};
