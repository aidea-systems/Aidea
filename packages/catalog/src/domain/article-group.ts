import type { ArticleGroupId, BusinessUnitId } from '@bi/core';
import type { articleGroups } from '../infrastructure/db/tables/article-groups.js';

/**
 * Longest allowed group name. Paired with the DB CHECK
 * `article_groups_name_check` in migration 0000 (ADR 0012).
 */
export const ARTICLE_GROUP_NAME_MAX_LENGTH = 120;

/**
 * Domain shape of an ArticleGroup row: a named group of the articles of
 * one business unit. See docs/modules/catalog.md.
 *
 * `businessUnitId` is create-only. `name` is stored trimmed; callers
 * trim at their boundary. `sortOrder` is a whole number from 0; lower
 * comes first.
 */
export type ArticleGroup = {
  readonly id: ArticleGroupId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly name: string;
  readonly sortOrder: number;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** The fields `updateArticleGroup` may change (ADR 0013). `metadata` replaces wholesale. */
export type UpdatableArticleGroupFields = {
  name: string;
  sortOrder: number;
  metadata: Record<string, unknown>;
};

export function rowToArticleGroup(row: typeof articleGroups.$inferSelect): ArticleGroup {
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    name: row.name,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
