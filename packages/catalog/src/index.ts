/**
 * Implementation of the catalog module: what a business unit sells and
 * at what price. See docs/modules/catalog.md.
 *
 * Other modules must not import from here. apps/api imports this package
 * at the composition root to register the module, run its migrations
 * and serve its routes.
 */

export { catalogModule } from './module.js';
export { catalogMigrations } from './infrastructure/db/module-migrations.js';
export { articleGroups } from './infrastructure/db/tables/article-groups.js';
export { articles } from './infrastructure/db/tables/articles.js';

// Implementations of the interfaces in @bi/catalog-api, for the
// composition root to hand to other modules.
export { articleLookup } from './api/article-lookup.js';

// Domain types.
export type { ArticleGroup, UpdatableArticleGroupFields } from './domain/article-group.js';
export { ARTICLE_GROUP_NAME_MAX_LENGTH } from './domain/article-group.js';
export type { Article, UpdatableArticleFields } from './domain/article.js';
export { ARTICLE_NAME_MAX_LENGTH } from './domain/article.js';

// Reads.
export {
  type ArticleGroupCursor,
  type ArticleGroupListFilters,
  type ArticleGroupPage,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  findArticleGroupById,
  listArticleGroups,
} from './infrastructure/repositories/article-group-repository.js';
export {
  type ArticleCursor,
  type ArticleListFilters,
  type ArticlePage,
  findArticleById,
  listArticles,
} from './infrastructure/repositories/article-repository.js';

// Services.
export type { BusinessUnitGateError } from './services/require-active-business-unit.js';
export {
  type ArticleGroupDeps,
  type CreateArticleGroupError,
  type CreateArticleGroupInput,
  createArticleGroup,
} from './services/create-article-group.js';
export {
  type UpdateArticleGroupError,
  updateArticleGroup,
} from './services/update-article-group.js';
export {
  type DeactivateArticleGroupError,
  deactivateArticleGroup,
} from './services/deactivate-article-group.js';
export {
  type ReactivateArticleGroupError,
  reactivateArticleGroup,
} from './services/reactivate-article-group.js';
export {
  type ArticleDeps,
  type ArticleReferenceError,
  type CreateArticleError,
  type CreateArticleInput,
  createArticle,
} from './services/create-article.js';
export { type UpdateArticleError, updateArticle } from './services/update-article.js';
export { type DeactivateArticleError, deactivateArticle } from './services/deactivate-article.js';
export { type ReactivateArticleError, reactivateArticle } from './services/reactivate-article.js';
