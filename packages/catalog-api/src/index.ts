/**
 * Public API of the catalog module.
 *
 * This package contains only types and interfaces - no implementation.
 * Other modules import from here. The implementation in @bi/catalog is
 * wired in at the composition root (apps/api).
 *
 * Entries are added when another module needs them.
 */

export type { ArticleForSale, ArticleLookup } from './article-lookup.js';
