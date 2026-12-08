import type { ArticleLookup } from '@bi/catalog-api';
import { findArticlesForSale } from '../infrastructure/repositories/article-repository.js';

/**
 * The catalog module's implementation of `ArticleLookup` from
 * `@bi/catalog-api`. The composition root hands this to modules that
 * sell; they never import it themselves.
 *
 * Runs on the caller's transaction, so RLS scopes it to the caller's
 * tenant, and the query itself is scoped to the business unit: an
 * article of another unit or tenant is simply not in the answer.
 */
export const articleLookup: ArticleLookup = {
  async findArticles(tx, businessUnitId, ids) {
    return findArticlesForSale(tx, businessUnitId, ids);
  },
};
